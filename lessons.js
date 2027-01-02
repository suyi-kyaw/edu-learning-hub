/**
 * =========================================================
 * JIEDEEDU - LESSONS & CURRICULUM CONTROLLER (lessons.js)
 * 3-Category Dynamic Curriculum System & 3-Section Lesson Workspace
 * (Video Lesson, Practice Exercises, Writing & Stroke Order)
 * Driven by SheetJS (XLSX) parser reading data/lessons.xlsx
 * =========================================================
 */

(function () {
  'use strict';

  // --- Global State ---
  let lessonsWorkbook = null;
  let allLessons = [];
  let allExercises = [];
  let allWriting = [];
  let allVocabulary = [];
  let allPronunciation = [];
  let allBonus = [];
  let bonusSheetHydrated = false;
  let lessonsHydrated = false;
  let lastAppliedLessonsUpdatedMs = 0;
  let lastLoadedLessonsUpdatedAt = '';

  function readInitialSubjectFromUrl() {
    try {
      const raw = new URLSearchParams(window.location.search).get('subject');
      if (raw && String(raw).trim()) {
        return String(raw).trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'chinese';
      }
    } catch (_) {}
    return 'chinese';
  }

  let activeSubjectId = readInitialSubjectFromUrl(); // Selected subject/language slug from ?subject= (defaults to 'chinese')
  let activeCourseName = activeSubjectId === 'chinese' ? 'HSK 2' : ''; // 'HSK 2' or custom courses added in Admin
  let initialUrlParamsApplied = false;
  let activeLesson = null;
  let activeLessonVideoIndex = 0;
  let activeWorkspaceTab = 'video'; // 'video', 'listening', 'reading', 'writing', 'speaking', 'bonus'
  let activeWritingCharIndex = 0;
  let activeWritingMode = 'stroke'; // 'stroke' | 'exercises' (covers pinyin-write, sentence-translate, question-from-answer, describe-picture, component-match)
  let activeWritingModeLessonId = '';
  let activeWritingSource = 'admin'; // 'admin' | 'vocab' | 'custom'
  let activeWritingGlyphIndex = 0;
  let activeWritingWordKey = '';
  let activeWordSlotScores = {};
  let practiceAllWritingSequence = false;
  let activeWritingSlotQueue = [];
  let customWritingWordsByLesson = {};
  let writingAutoAdvanceTimer = null;
  let writingCustomInputNotice = '';
  const CUSTOM_WRITING_STORAGE_KEY = 'linguapath_custom_writing_words_v1';
  try {
    const savedCustomWords = localStorage.getItem(CUSTOM_WRITING_STORAGE_KEY);
    if (savedCustomWords) {
      const parsed = JSON.parse(savedCustomWords);
      if (parsed && typeof parsed === 'object') {
        customWritingWordsByLesson = parsed;
      }
    }
  } catch (_) {}
  let exerciseAnswersState = { listening: {}, reading: {}, 'writing-translate': {}, 'writing-qfa': {}, 'writing-picture': {} };
  const autoReviewedLessons = new Set();
  let studentSlideDecks = [];
  let batchExtraExercises = [];
  let myExerciseSubmissionsByKey = {};
  let localTranslationStateByKey = {};
  let localSpeakingStateByKey = {};
  let speakingRecordedDraftByKey = {};
  let activeSpeakingRecorder = null;
  let deferredPronunciationRefreshPending = false;
  let activeExtraFetchToken = 0;

  function getExerciseSubmissionKey(source, exerciseId) {
    const src = String(source || 'standard').trim().toLowerCase() === 'extra' ? 'extra' : 'standard';
    return `${src}:${String(exerciseId || '').trim()}`;
  }

  function safeStudentMediaUrl(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    if (/^(javascript|vbscript|data):/i.test(s)) return '';
    if (/^(https?:\/\/|\/|\.\/)/i.test(s)) return s;
    return s;
  }

  function shortExerciseHash(text) {
    const str = String(text || '');
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36).slice(0, 8);
  }

  function getStableExerciseId(ex, sectionKey, fallbackIdx) {
    if (ex && ex.isExtra && (ex.extraId || ex.id)) return String(ex.extraId || ex.id).trim();
    if (ex && ex.id && String(ex.id).trim()) return String(ex.id).trim();
    const orderNum = Number(ex && (ex.order || ex.orderNum)) || fallbackIdx || 1;
    const basis = String((ex && (ex.question || ex.audioText || ex.chinese || ex.pinyin || ex.imageUrl)) || '').trim();
    return `${String(sectionKey || 'reading').replace(/[^a-z0-9_-]/gi, '')}_q${orderNum}_${shortExerciseHash(basis)}`;
  }

  async function getSignedInAuthToken() {
    try {
      if (window.LinguaAuth && typeof window.LinguaAuth.getIdToken === 'function') {
        const tok = await window.LinguaAuth.getIdToken();
        if (tok && String(tok).trim()) return String(tok).trim();
      }
    } catch (_) {}
    return '';
  }

  async function callLessonExercisesApi(path, options = {}) {
    const token = await getSignedInAuthToken();
    if (!token) return null;
    const headers = Object.assign({ Accept: 'application/json' }, options.headers || {}, {
      Authorization: `Bearer ${token}`
    });
    const fetchOpts = Object.assign({ cache: 'no-store' }, options, { headers });
    try {
      if (window.LinguaBackend && typeof window.LinguaBackend.ensureWorkerBaseResolved === 'function') {
        await window.LinguaBackend.ensureWorkerBaseResolved(1200).catch(() => {});
      }
      if (window.LinguaBackend && typeof window.LinguaBackend.fetchApiWithFailover === 'function') {
        const attempt = await window.LinguaBackend.fetchApiWithFailover(path, fetchOpts, { retries: 0, timeoutMs: 10000 });
        if (!attempt?.res?.ok) return null;
        return attempt?.parsed?.data || null;
      }
      const base =
        window.LinguaBackend && typeof window.LinguaBackend.getApiBase === 'function'
          ? String(window.LinguaBackend.getApiBase() || '').replace(/\/+$/, '')
          : '';
      const resp = await fetch(`${base}${path}`, fetchOpts);
      if (!resp.ok) return null;
      return await resp.json().catch(() => null);
    } catch (_) {
      return null;
    }
  }

  async function callGradeTranslationApi(payload) {
    const token = await getSignedInAuthToken();
    const headers = {
      Accept: 'application/json',
      'Content-Type': 'application/json'
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    const fetchOpts = {
      method: 'POST',
      cache: 'no-store',
      headers,
      body: JSON.stringify(payload || {})
    };
    try {
      if (window.LinguaBackend && typeof window.LinguaBackend.ensureWorkerBaseResolved === 'function') {
        await window.LinguaBackend.ensureWorkerBaseResolved(1200).catch(() => {});
      }
      if (window.LinguaBackend && typeof window.LinguaBackend.fetchApiWithFailover === 'function') {
        const attempt = await window.LinguaBackend.fetchApiWithFailover('/api/exercises/grade-translation', fetchOpts, { retries: 0, timeoutMs: 25000 });
        const data = (attempt && attempt.parsed && attempt.parsed.data) || {};
        if (!attempt || !attempt.res || !attempt.res.ok) {
          throw new Error(String(data.error || `Grading request failed (${attempt?.res?.status || 'network'})`));
        }
        return data;
      }
      const base =
        window.LinguaBackend && typeof window.LinguaBackend.getApiBase === 'function'
          ? String(window.LinguaBackend.getApiBase() || '').replace(/\/+$/, '')
          : '';
      const resp = await fetch(`${base}/api/exercises/grade-translation`, fetchOpts);
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(String(data.error || `Grading request failed (${resp.status})`));
      }
      return data;
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Could not reach grading server.' };
    }
  }

  async function callGradeSpeakingApi(payload) {
    const token = await getSignedInAuthToken();
    const headers = {
      Accept: 'application/json',
      'Content-Type': 'application/json'
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    const fetchOpts = {
      method: 'POST',
      cache: 'no-store',
      headers,
      body: JSON.stringify(payload || {})
    };
    try {
      if (window.LinguaBackend && typeof window.LinguaBackend.ensureWorkerBaseResolved === 'function') {
        await window.LinguaBackend.ensureWorkerBaseResolved(1200).catch(() => {});
      }
      if (window.LinguaBackend && typeof window.LinguaBackend.fetchApiWithFailover === 'function') {
        const attempt = await window.LinguaBackend.fetchApiWithFailover('/api/exercises/grade-speaking', fetchOpts, { retries: 0, timeoutMs: 45000 });
        const data = (attempt && attempt.parsed && attempt.parsed.data) || {};
        if (!attempt || !attempt.res || !attempt.res.ok) {
          throw new Error(String(data.error || `Speaking grading request failed (${attempt?.res?.status || 'network'})`));
        }
        return data;
      }
      const base =
        window.LinguaBackend && typeof window.LinguaBackend.getApiBase === 'function'
          ? String(window.LinguaBackend.getApiBase() || '').replace(/\/+$/, '')
          : '';
      const resp = await fetch(`${base}/api/exercises/grade-speaking`, fetchOpts);
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(String(data.error || `Speaking grading request failed (${resp.status})`));
      }
      return data;
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Could not reach speaking grading server.' };
    }
  }

  function getBatchExtraForSkill(lesson, skill) {
    if (!lesson || !Array.isArray(batchExtraExercises) || !batchExtraExercises.length) return [];
    const targetSkill = String(skill || '').trim().toLowerCase();
    return batchExtraExercises
      .filter((it) => {
        if (!it || !isSameLessonId(it.lessonId, lesson.id)) return false;
        if (it.showInLessonPage === false) return false;
        return String(it.skill || '').trim().toLowerCase() === targetSkill;
      })
      .sort((a, b) => (Number(a.orderNum || a.order) || 1) - (Number(b.orderNum || b.order) || 1));
  }

  function isExtraOpenAnswerItem(it) {
    if (!it) return false;
    const t = String(it.type || '').trim().toLowerCase();
    return Boolean(it.isOpenAnswer) || t === 'open-response';
  }

  function mapExtraExerciseToNormalized(ex, idx) {
    const type = String(ex.type || (ex.skill === 'listening' ? 'listening' : ex.skill === 'speaking' ? 'pronunciation' : 'multiple-choice')).trim().toLowerCase();
    return {
      ...ex,
      _idx: 10000 + idx,
      isExtra: true,
      exerciseSource: 'extra',
      extraId: String(ex.id || ''),
      lessonId: ex.lessonId,
      order: 1000 + (Number(ex.orderNum || ex.order) || idx + 1),
      type,
      answer: firstNonEmptyVal(ex.correctAnswer, ex.answer),
      maxPoints: Number(ex.maxPoints) > 0 ? Number(ex.maxPoints) : isExtraOpenAnswerItem(ex) ? 10 : 1,
      isOpenAnswer: isExtraOpenAnswerItem(ex)
    };
  }

  function renderTeacherFeedbackInlineHTML(sub) {
    if (!sub || typeof sub !== 'object') return '';
    const status = String(sub.status || '').trim().toLowerCase();
    const feedback = String(sub.teacherFeedback || '').trim();
    const grader = String(sub.gradedByName || 'Teacher').trim();
    const maxPts = Number(sub.maxPoints) > 0 ? Number(sub.maxPoints) : 10;
    const hasTeacherScore = sub.teacherScore !== null && sub.teacherScore !== undefined && Number.isFinite(Number(sub.teacherScore));
    if (status === 'graded' || (hasTeacherScore && feedback)) {
      const scoreTxt = hasTeacherScore ? `${Number(sub.teacherScore)} / ${maxPts} pts` : 'Reviewed';
      return `
        <div class="lp-teacher-feedback-box is-graded">
          <div class="lp-teacher-feedback-head">
            <span class="lp-tfb-label">Teacher Grade</span>
            <span class="lp-tfb-score">${escapeHTML(scoreTxt)}</span>
          </div>
          ${feedback ? `<p class="lp-teacher-feedback-text">${wrapChineseInKaiti(escapeHTML(feedback))}</p>` : ''}
          <div class="lp-teacher-feedback-meta">Graded by ${escapeHTML(grader)}</div>
        </div>
      `;
    }
    if (status === 'pending_review') {
      return `
        <div class="lp-teacher-feedback-box is-pending">
          <div class="lp-teacher-feedback-head">
            <span class="lp-tfb-label">Submitted</span>
            <span class="lp-tfb-score">Waiting for teacher review</span>
          </div>
        </div>
      `;
    }
    if (feedback) {
      return `
        <div class="lp-teacher-feedback-box is-graded">
          <div class="lp-teacher-feedback-head">
            <span class="lp-tfb-label">Teacher Note</span>
            <span class="lp-tfb-score">${escapeHTML(grader)}</span>
          </div>
          <p class="lp-teacher-feedback-text">${wrapChineseInKaiti(escapeHTML(feedback))}</p>
        </div>
      `;
    }
    return '';
  }

  function buildExtraOpenAnswerCardHTML(ex, skillKey, idx, mediaFbGuard) {
    const exId = String(ex.id || ex.extraId || `extra_open_${skillKey}_${idx}`);
    const sub = myExerciseSubmissionsByKey[getExerciseSubmissionKey('extra', exId)] || null;
    const maxPts = Number(ex.maxPoints) > 0 ? Number(ex.maxPoints) : 10;
    const prompt = String(ex.question || ex.targetText || ex.title || 'Write your answer below.').trim();
    const audioRaw = safeStudentMediaUrl(ex.audioUrl || '');
    const audioSrc = audioRaw ? backendAssetUrl(audioRaw) : '';
    const imgRaw = safeStudentMediaUrl(ex.imageUrl || '');
    const imgSrc = imgRaw ? backendAssetUrl(imgRaw) : '';
    const prevVal = sub ? String(sub.studentAnswer || '') : '';
    const spokenHint = String(ex.audioText || ex.targetText || '').trim();
    const safeDom = `${skillKey}-${idx}-${shortExerciseHash(exId)}`;
    return `
      <div class="quiz-card-item lp-open-answer-card" data-open-card="${escapeHTML(safeDom)}">
        <div class="lp-open-answer-head">
          <div class="quiz-question-number" style="margin:0;">
            Open Answer • ${escapeHTML(skillKey.charAt(0).toUpperCase() + skillKey.slice(1))}
            <span class="lp-extra-tag">Batch Extra</span>
          </div>
          <span class="lp-open-points">${escapeHTML(String(maxPts))} pts</span>
        </div>
        ${ex.pinyin ? `<div class="quiz-pinyin-cue-bar"><span class="quiz-pinyin-cue-label">Pinyin:</span><span class="quiz-pinyin-cue-value">${escapeHTML(ex.pinyin)}</span></div>` : ''}
        <h4 class="quiz-question-text">${wrapChineseInKaiti(escapeHTML(prompt))}</h4>
        ${ex.meaning ? `<div class="lp-open-subline">${escapeHTML(ex.meaning)}</div>` : ''}
        ${
          imgSrc
            ? `<div class="lp-open-media-wrap"><img src="${escapeHTML(imgSrc)}" data-lp-media-raw="${escapeHTML(imgRaw)}" alt="Exercise prompt image" loading="lazy" onerror="${mediaFbGuard || ''} this.style.display='none';" /></div>`
            : ''
        }
        ${
          audioSrc
            ? `<div class="quiz-audio-bar"><audio src="${escapeHTML(audioSrc)}" data-tts-text="${escapeHTML(spokenHint)}" controls preload="metadata" class="quiz-audio-player" onerror="${mediaFbGuard || ''}"></audio></div>`
            : spokenHint
            ? `<div class="quiz-audio-bar"><button type="button" class="quiz-tts-btn" data-speak-text="${escapeHTML(spokenHint)}">🔊 Listen</button></div>`
            : ''
        }
        <textarea
          class="lp-open-answer-input"
          rows="4"
          maxlength="4000"
          data-open-textarea
          placeholder="Type your response here…"
          aria-label="Your open answer"
        >${escapeHTML(prevVal)}</textarea>
        <div class="lp-open-answer-actions">
          <button
            type="button"
            class="btn btn-primary lp-open-answer-submit"
            data-open-ex-id="${escapeHTML(exId)}"
            data-open-skill="${escapeHTML(skillKey)}"
            data-open-type="${escapeHTML(String(ex.type || 'open-response'))}"
            data-open-max-points="${escapeHTML(String(maxPts))}"
            data-open-question="${escapeHTML(prompt.slice(0, 600))}"
          >${sub ? 'Update Answer' : 'Submit Answer'}</button>
          <span class="lp-open-answer-status" data-open-status></span>
        </div>
        <div data-open-feedback-slot>${renderTeacherFeedbackInlineHTML(sub)}</div>
      </div>
    `;
  }

  function bindOpenAnswerCards(panel, lesson) {
    if (!panel || !lesson) return;
    panel.querySelectorAll('.lp-open-answer-card').forEach((card) => {
      const btn = card.querySelector('.lp-open-answer-submit');
      const ta = card.querySelector('[data-open-textarea]');
      const statusEl = card.querySelector('[data-open-status]');
      const fbSlot = card.querySelector('[data-open-feedback-slot]');
      if (!btn || !ta) return;
      btn.onclick = async () => {
        const answerText = String(ta.value || '').trim();
        if (!answerText) {
          if (statusEl) statusEl.textContent = 'Please type an answer before submitting.';
          ta.focus();
          return;
        }
        const token = await getSignedInAuthToken();
        if (!token) {
          if (statusEl) statusEl.textContent = 'Please sign in to submit your answer to your teacher.';
          return;
        }
        btn.disabled = true;
        if (statusEl) statusEl.textContent = 'Submitting…';
        const saved = await submitLessonExerciseAnswer({
          lessonId: lesson.id,
          lessonTitle: lesson.title || '',
          exerciseSource: 'extra',
          exerciseId: btn.getAttribute('data-open-ex-id') || '',
          skill: btn.getAttribute('data-open-skill') || 'reading',
          exerciseType: btn.getAttribute('data-open-type') || 'open-response',
          questionSnapshot: btn.getAttribute('data-open-question') || '',
          studentAnswer: answerText,
          isOpenAnswer: true,
          maxPoints: Number(btn.getAttribute('data-open-max-points')) || 10
        });
        btn.disabled = false;
        if (saved) {
          btn.textContent = 'Update Answer';
          if (statusEl) statusEl.textContent = 'Saved for teacher grading.';
          if (fbSlot) fbSlot.innerHTML = renderTeacherFeedbackInlineHTML(saved);
        } else {
          if (statusEl) statusEl.textContent = 'Could not submit right now. Please try again.';
        }
      };
    });
  }

  async function submitLessonExerciseAnswer(payload) {
    if (!payload || !payload.lessonId || !payload.exerciseId) return null;
    const data = await callLessonExercisesApi(`/api/lessons/${encodeURIComponent(payload.lessonId)}/exercise-submissions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (data && data.success && data.submission) {
      const sub = data.submission;
      const key = getExerciseSubmissionKey(sub.exerciseSource || payload.exerciseSource, sub.exerciseId || payload.exerciseId);
      myExerciseSubmissionsByKey[key] = sub;
      return sub;
    }
    return null;
  }

  async function fetchBatchExtraExercisesAndSubmissions(lessonId) {
    if (!lessonId) return;
    const token = ++activeExtraFetchToken;
    const data = await callLessonExercisesApi(`/api/lessons/${encodeURIComponent(lessonId)}/extra-exercises`);
    if (token !== activeExtraFetchToken) return;
    if (!activeLesson || !isSameLessonId(activeLesson.id, lessonId)) return;
    if (!data || !data.success) return;
    batchExtraExercises = Array.isArray(data.exercises) ? data.exercises : [];
    const nextSubs = {};
    (Array.isArray(data.submissions) ? data.submissions : []).forEach((s) => {
      if (!s || !s.exerciseId) return;
      nextSubs[getExerciseSubmissionKey(s.exerciseSource, s.exerciseId)] = s;
    });
    myExerciseSubmissionsByKey = nextSubs;
    renderListeningSection(activeLesson);
    renderReadingSection(activeLesson);
    renderWritingSection(activeLesson);
    if (activeSpeakingRecorder) {
      deferredPronunciationRefreshPending = true;
    } else {
      deferredPronunciationRefreshPending = false;
      renderPronunciationSection(activeLesson);
    }
  }

  async function loadStudentSlideDecks() {
    if (!window.LinguaAuth || typeof window.LinguaAuth.fetchStudentLessonSlideDecks !== 'function') {
      return studentSlideDecks;
    }
    try {
      const decks = await window.LinguaAuth.fetchStudentLessonSlideDecks();
      if (Array.isArray(decks)) {
        studentSlideDecks = decks.filter(
          (d) => d && d.linkToLessonDownload === true && String(d.lessonId || '').trim()
        );
      }
    } catch (_) {}
    return studentSlideDecks;
  }

  function getLinkedSlidePdfDecksForLesson(lesson) {
    if (!lesson || !lesson.id || !Array.isArray(studentSlideDecks) || !studentSlideDecks.length) return [];
    return studentSlideDecks.filter(
      (d) => d && d.linkToLessonDownload === true && d.lessonId && isSameLessonId(d.lessonId, lesson.id)
    );
  }

  function getSlideDeckDownloadFilename(deck, lesson) {
    const rawName = String((deck && deck.title) || (lesson && lesson.title) || (lesson && lesson.id) || 'lesson-slides')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'lesson-slides';
    return `${rawName}-slides.pdf`;
  }

  function getCombinedLessonDownloadItems(lesson) {
    const pdfItems = getLessonPdfList(lesson).map((p) => ({
      ...p,
      kind: 'pdf',
      subtitle:
        p.filename && p.title.trim().toLowerCase() !== p.filename.replace(/\.pdf$/i, '').trim().toLowerCase()
          ? p.filename
          : 'PDF Workbook · Ready to download'
    }));
    const slideItems = getLinkedSlidePdfDecksForLesson(lesson).map((deck, idx) => {
      const slideCount = Number(deck.slideCount) || 0;
      const fileName = getSlideDeckDownloadFilename(deck, lesson);
      const baseTitle = String(deck.title || `${lesson.title || lesson.id} Slides`).trim();
      return {
        kind: 'slide',
        order: pdfItems.length + idx + 1,
        deck,
        title: `${baseTitle} (Teaching Slides PDF)`,
        url: '',
        filename: fileName,
        subtitle: `Teaching Slides · PDF Export${slideCount ? ` (${slideCount} slides)` : ''}`
      };
    });
    return [...pdfItems, ...slideItems];
  }

  async function downloadCombinedLessonItem(item, lesson, onStatus) {
    if (!item) return false;
    if (item.kind === 'slide' && item.deck) {
      if (!window.LinguaSlideExporter || typeof window.LinguaSlideExporter.downloadDeckAsPdf !== 'function') {
        if (onStatus) onStatus('Slide PDF exporter is still loading. Please try again in a moment.', 'error');
        return false;
      }
      if (onStatus) onStatus(`Preparing ${item.filename}…`, 'info');
      try {
        await window.LinguaSlideExporter.downloadDeckAsPdf(item.deck, item.filename);
        if (onStatus) onStatus(`Download started (${item.filename}).`, 'success');
        return true;
      } catch (err) {
        if (onStatus) onStatus((err && err.message) || `Failed to export ${item.filename}.`, 'error');
        return false;
      }
    }
    return downloadSinglePdfItem(item, lesson, onStatus);
  }

  function trackLessonSkillExercise(payload) {
    if (!isAuthenticatedMember()) return;
    if (!window.LinguaAuth || typeof window.LinguaAuth.recordLessonSkillProgress !== 'function') return;
    const lessonId = String((payload && payload.lessonId) || (activeLesson && activeLesson.id) || '').trim();
    if (!lessonId) return;
    window.LinguaAuth.recordLessonSkillProgress({
      lessonId,
      skill: payload.skill,
      attemptedDelta: typeof payload.attemptedDelta === 'number' ? payload.attemptedDelta : 1,
      correctDelta: typeof payload.correctDelta === 'number' ? payload.correctDelta : (payload.isCorrect ? 1 : 0),
      scorePct: typeof payload.scorePct === 'number' ? payload.scorePct : undefined,
      completed: Boolean(payload.completed),
      missedItem: payload.missedItem || null
    }).catch(() => {});
  }

  function backendApiUrl(path) {
    if (window.LinguaBackend && typeof window.LinguaBackend.apiUrl === 'function') {
      return window.LinguaBackend.apiUrl(path);
    }
    return path;
  }

  function backendAssetUrl(path) {
    if (window.LinguaBackend && typeof window.LinguaBackend.assetUrl === 'function') {
      return window.LinguaBackend.assetUrl(path);
    }
    return path;
  }

  function parseLessonVideoSource(rawUrl) {
    const clean = String(rawUrl || '').trim();
    if (window.LinguaBackend && typeof window.LinguaBackend.parseExternalVideoSource === 'function') {
      return window.LinguaBackend.parseExternalVideoSource(clean);
    }
    return {
      raw: clean,
      mode: 'video',
      provider: /^https?:\/\//i.test(clean) ? 'direct' : 'uploaded',
      label: '',
      streamUrl: backendAssetUrl(clean),
      embedUrl: '',
      autoplayEmbedUrl: '',
      thumbnailUrl: '',
      isExternal: false,
      isEmbed: false
    };
  }

  function backendAvailable() {
    if (window.LinguaBackend && typeof window.LinguaBackend.hasBackend === 'function') {
      return window.LinguaBackend.hasBackend();
    }
    return true;
  }

  function isAuthenticatedMember() {
    return Boolean(window.LinguaAuth && typeof window.LinguaAuth.getState === 'function' && window.LinguaAuth.getState().user);
  }

  function getScopedProgressKey() {
    const uid = window.LinguaAuth?.getState()?.user?.uid;
    return uid ? `linguapath_lesson_progress_${uid}` : 'linguapath_lesson_progress';
  }

  function isCurriculumLessonCompleted(lessonId) {
    if (!lessonId || !isAuthenticatedMember()) return false;
    if (window.LinguaAuth && typeof window.LinguaAuth.isLessonCompleted === 'function') {
      return window.LinguaAuth.isLessonCompleted(String(lessonId).trim());
    }
    return false;
  }

  // Canvas drawing state
  let canvas = null;
  let ctx = null;
  let isDrawing = false;
  let lastX = 0;
  let lastY = 0;
  let showGhostChar = true;

  // Strictly render only saved curriculum data from Cloudflare D1 / Excel / JSON (zero hardcoded fallback banks)

  // --- Guaranteed Core Courses (plus any dynamic Admin courses with lessons) ---
  const BASE_COURSES = ['HSK 2'];

  // --- Utilities ---
  function escapeHTML(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  // Render Chinese text output inside an HTML block styled with 楷体
  function renderChineseKaitiBlock(text, extraClass = '', extraStyle = '') {
    if (!text) return '';
    return `<div class="chinese-kaiti-block chinese-kaiti ${extraClass}" style="font-family: 'KaiTi', 'STKaiti', '楷体', 'Kaiti SC', 'KaiTi_GB2312', 'BiauKai', 'Ma Shan Zheng', 'Noto Serif SC', serif; ${extraStyle}">${escapeHTML(text)}</div>`;
  }

  function renderChineseKaitiInline(text, extraClass = '', extraStyle = '') {
    if (!text) return '';
    return `<span class="chinese-kaiti ${extraClass}" style="font-family: 'KaiTi', 'STKaiti', '楷体', 'Kaiti SC', 'KaiTi_GB2312', 'BiauKai', 'Ma Shan Zheng', 'Noto Serif SC', serif; ${extraStyle}">${escapeHTML(text)}</span>`;
  }

  function wrapChineseInKaiti(str) {
    if (!str) return '';
    return String(str).replace(/([\u4e00-\u9fa5\u3400-\u4dbf\u2e80-\u2eff\u31c0-\u31ef\u3000-\u303f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65]+)/g, '<span class="chinese-kaiti" style="font-family: \'KaiTi\', \'STKaiti\', \'楷体\', \'Kaiti SC\', \'Ma Shan Zheng\', serif;">$1</span>');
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

  function courseKeySlug(courseName) {
    return String(courseName || '').trim().toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '');
  }

  function isSameLessonId(a, b) {
    const norm = (val) => String(val || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
    const cleanA = norm(a);
    const cleanB = norm(b);
    if (!cleanA || !cleanB) return false;
    return cleanA === cleanB || cleanA === `lesson${cleanB}` || cleanB === `lesson${cleanA}`;
  }

  function normalizeLessonRow(l) {
    if (!l || typeof l !== 'object') return l;
    const id = String(l.id || l.lessonId || l.lesson_id || '').trim();
    const course = normalizeCourseName(l.course || l.courseName || l.category || 'HSK 2');
    const category = String(l.category || l.course || course).trim();
    const categoryKey = String(l.categoryKey || l.category_key || courseKeySlug(course)).trim();
    const categoryNum = String(l.categoryNum || l.category_num || 'Course 1').trim();
    const title = String(l.title || l.Title || id).trim();
    const chineseTitle = String(l.chineseTitle || l.chinese_title || l.chinese || '').trim();
    const pinyin = String(l.pinyin || l.Pinyin || '').trim();
    const meaning = String(l.meaning || l.Meaning || '').trim();
    const level = String(l.level || l.Level || course).trim();
    const description = String(l.description || l.Description || '').trim();
    const rawVideoUrl = String(l.videoUrl || l.video_url || l.video || '').trim();
    const videosJson = String(l.videosJson || l.videos_json || '').trim();
    const parsedVideoItems =
      window.LinguaBackend && typeof window.LinguaBackend.parseLessonVideoItems === 'function'
        ? window.LinguaBackend.parseLessonVideoItems({ ...l, videoUrl: rawVideoUrl, videosJson }, rawVideoUrl, title || chineseTitle || id, id)
        : [];
    const videoUrl = parsedVideoItems.length ? parsedVideoItems[0].url : rawVideoUrl;
    const posterUrl = String(l.posterUrl || l.poster_url || l.poster || '').trim();
    const fullAudio = String(l.fullAudio || l.full_audio || l.audio || '').trim();
    const rawPdfUrl = String(l.pdfUrl || l.pdf_url || l.PdfUrl || l.pdf || '').trim();
    const pdfsJson = String(l.pdfsJson || l.pdfs_json || '').trim();
    const parsedPdfItems =
      window.LinguaBackend && typeof window.LinguaBackend.parseLessonPdfItems === 'function'
        ? window.LinguaBackend.parseLessonPdfItems({ ...l, pdfUrl: rawPdfUrl, pdfsJson }, rawPdfUrl, title || chineseTitle || id, id)
        : [];
    const pdfUrl = parsedPdfItems.length ? parsedPdfItems[0].url : rawPdfUrl;
    const keywords = String(l.keywords || l.Keywords || '').trim();
    const accessType = String(l.accessType || l.access_type || 'paid').trim().toLowerCase() === 'free' ? 'free' : 'paid';
    const price = Number(l.price) || (accessType === 'paid' ? 75000 : 0);
    const rawPracticePrice = Number(String(l.practicePrice ?? l.practice_price ?? '').replace(/,/g, '').trim());
    const practicePrice = Number.isFinite(rawPracticePrice) && rawPracticePrice > 0 ? Math.round(rawPracticePrice) : 0;
    const rawXp = Number(String(l.xp ?? l.xpPoints ?? l.xp_points ?? l.XP ?? 0).replace(/,/g, '').trim());
    const xp = Number.isFinite(rawXp) && rawXp > 0 ? Math.min(1000000, Math.round(rawXp)) : 0;
    const rawShow =
      l.showInLessonPage !== undefined
        ? l.showInLessonPage
        : l.show_in_lesson_page !== undefined
        ? l.show_in_lesson_page
        : l['Show In Lesson Page'];
    const hasExplicitShowFlag = rawShow !== undefined && rawShow !== null && String(rawShow).trim() !== '';
    const showInLessonPage = parseLessonShowInLessonPage(rawShow, true);
    const rawSubject = String(l.subject || l.subjectId || l.subject_id || l.language || '').trim();
    const subject = rawSubject
      ? rawSubject.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
      : '';
    return {
      ...l,
      id,
      lessonId: id,
      lesson_id: id,
      title,
      chineseTitle,
      chinese_title: chineseTitle,
      pinyin,
      meaning,
      level,
      course,
      ...(subject ? { subject, subjectId: subject } : {}),
      category,
      categoryKey,
      category_key: categoryKey,
      categoryNum,
      category_num: categoryNum,
      description,
      videoUrl,
      video_url: videoUrl,
      videosJson: parsedVideoItems.length ? JSON.stringify(parsedVideoItems) : videosJson,
      posterUrl,
      poster_url: posterUrl,
      fullAudio,
      full_audio: fullAudio,
      pdfUrl,
      pdf_url: pdfUrl,
      pdfsJson: parsedPdfItems.length ? JSON.stringify(parsedPdfItems) : pdfsJson,
      keywords,
      accessType,
      access_type: accessType,
      price,
      practicePrice,
      xp,
      showInLessonPage,
      _hasExplicitShowFlag: hasExplicitShowFlag
    };
  }

  function getLessonXpValue(lesson) {
    const raw = Number(String(lesson?.xp ?? lesson?.xpPoints ?? lesson?.xp_points ?? lesson?.XP ?? 0).replace(/,/g, '').trim());
    if (Number.isFinite(raw) && raw > 0) return Math.min(1000000, Math.round(raw));
    const id = String(lesson?.id || lesson?.lessonId || '').trim();
    if (id && window.LinguaAuth && typeof window.LinguaAuth.getLessonXp === 'function') {
      return window.LinguaAuth.getLessonXp(id);
    }
    return 0;
  }

  function parseLessonShowInLessonPage(val, defaultVal = true) {
    if (val === undefined || val === null || String(val).trim() === '') return Boolean(defaultVal);
    if (typeof val === 'boolean') return val;
    if (typeof val === 'number') return val !== 0;
    const s = String(val).trim().toLowerCase();
    if (s === 'false' || s === '0' || s === 'no' || s === 'off' || s === 'hidden' || s === 'draft') return false;
    if (s === 'true' || s === '1' || s === 'yes' || s === 'on' || s === 'visible' || s === 'published') return true;
    return Boolean(defaultVal);
  }

  function isTextOnlyExerciseType(typeVal) {
    const t = String(typeVal || '').trim().toLowerCase();
    return (
      t === 'listening' ||
      t === 'multiple-choice' ||
      t === 'shared-text-match' ||
      t === 'fill-blank' ||
      t === 'pinyin-write' ||
      t === 'write-hanzi' ||
      t === 'sentence-translate' ||
      t === 'question-from-answer' ||
      t === 'describe-picture' ||
      t === 'speak-make-sentence'
    );
  }

  function isSharedBankExerciseType(typeVal) {
    const t = String(typeVal || '').trim().toLowerCase();
    return t === 'shared-image-match' || t === 'shared-text-match' || t === 'listening-shared-image';
  }

  function isGroupedExerciseType(typeVal) {
    const t = String(typeVal || '').trim().toLowerCase();
    return (
      isSharedBankExerciseType(t) ||
      t === 'pinyin-write' ||
      t === 'write-hanzi' ||
      t === 'sentence-translate' ||
      t === 'question-from-answer' ||
      t === 'describe-picture' ||
      t === 'speak-make-sentence' ||
      t === 'component-match'
    );
  }

  function normalizeExerciseRow(r, idx) {
    if (!r || typeof r !== 'object') return r;
    const lessonId = String(r.lessonId || r.lesson_id || r.LessonId || r['Lesson ID'] || '').trim();
    const order = Number(r.order || r.Order || r.sort_order || r.order_num) || idx + 1;
    const type = String(r.type || r.Type || 'multiple-choice').trim().toLowerCase() || 'multiple-choice';
    const isTextOnly = isTextOnlyExerciseType(type);
    const isGrouped = isGroupedExerciseType(type);
    const groupId = isGrouped ? String(r.groupId || r.group_id || r.GroupId || '').trim() : '';
    const groupTitle = isGrouped ? String(r.groupTitle || r.group_title || r.GroupTitle || '').trim() : '';
    const pinyin = String(r.pinyin || r.Pinyin || r.pinyinHint || r.pinyin_hint || '').trim();
    const question = String(r.question || r.Question || '').trim();
    const imageUrl = String(
      r.imageUrl || r.image_url || r.ImageUrl || r['Image URL'] || r.questionImage || r.question_image || ''
    ).trim();
    const videoUrl = String(r.videoUrl || r.video_url || r.VideoUrl || r.video || '').trim();
    const audioUrl = String(r.audioUrl || r.audio_url || r.AudioUrl || r.audio || '').trim();
    const audioText = String(
      r.audioText ||
        r.audio_text ||
        r.AudioText ||
        r.listeningSentence ||
        r.listening_sentence ||
        r.audioSentence ||
        r['Audio Sentence'] ||
        r['Listening Sentence'] ||
        ''
    ).trim();
    const rawVoice = String(r.audioVoice || r.audio_voice || r.AudioVoice || '').trim().toLowerCase();
    const audioVoice = rawVoice === 'male' ? 'male' : rawVoice === 'female' ? 'female' : '';
    const pickNonEmpty = (...vals) => {
      for (const v of vals) {
        if (v === undefined || v === null) continue;
        const s = String(v).trim();
        if (s !== '') return s;
      }
      return '';
    };
    const optionA = pickNonEmpty(r.optionA, r.option_a, r.OptionA, r['Option A']);
    const optionB = pickNonEmpty(r.optionB, r.option_b, r.OptionB, r['Option B']);
    const optionC = pickNonEmpty(r.optionC, r.option_c, r.OptionC, r['Option C']);
    const optionD = pickNonEmpty(r.optionD, r.option_d, r.OptionD, r['Option D']);
    const optionE = pickNonEmpty(r.optionE, r.option_e, r.OptionE, r['Option E']);
    const optionAImage = isTextOnly ? '' : pickNonEmpty(r.optionAImage, r.option_a_image, r.OptionAImage, r['Option A Image']);
    const optionBImage = isTextOnly ? '' : pickNonEmpty(r.optionBImage, r.option_b_image, r.OptionBImage, r['Option B Image']);
    const optionCImage = isTextOnly ? '' : pickNonEmpty(r.optionCImage, r.option_c_image, r.OptionCImage, r['Option C Image']);
    const optionDImage = isTextOnly ? '' : pickNonEmpty(r.optionDImage, r.option_d_image, r.OptionDImage, r['Option D Image']);
    const optionEImage = isTextOnly ? '' : pickNonEmpty(r.optionEImage, r.option_e_image, r.OptionEImage, r['Option E Image']);
    const answer = pickNonEmpty(r.answer, r.Answer, r.correct, r.correctAnswer);
    const explanation = pickNonEmpty(r.explanation, r.Explanation);
    return {
      ...r,
      lessonId,
      lesson_id: lessonId,
      order,
      type,
      groupId,
      group_id: groupId,
      groupTitle,
      group_title: groupTitle,
      pinyin,
      question,
      imageUrl,
      image_url: imageUrl,
      videoUrl,
      video_url: videoUrl,
      audioUrl,
      audio_url: audioUrl,
      audioText,
      audio_text: audioText,
      audioVoice,
      audio_voice: audioVoice,
      optionA,
      option_a: optionA,
      optionB,
      option_b: optionB,
      optionC,
      option_c: optionC,
      optionD,
      option_d: optionD,
      optionE,
      option_e: optionE,
      optionAImage,
      option_a_image: optionAImage,
      optionBImage,
      option_b_image: optionBImage,
      optionCImage,
      option_c_image: optionCImage,
      optionDImage,
      option_d_image: optionDImage,
      optionEImage,
      option_e_image: optionEImage,
      answer,
      explanation
    };
  }

  function normalizeWritingRow(w, idx) {
    if (!w || typeof w !== 'object') return w;
    const lessonId = String(w.lessonId || w.lesson_id || w.LessonId || w['Lesson ID'] || '').trim();
    const order = Number(w.order || w.Order || w.sort_order || w.order_num) || idx + 1;
    const character = String(w.character || w.Character || '').trim();
    const pinyin = String(w.pinyin || w.Pinyin || '').trim();
    const meaning = String(w.meaning || w.Meaning || '').trim();
    const strokeCount = Number(w.strokeCount || w.stroke_count || w.StrokeCount) || 6;
    const radical = String(w.radical || w.Radical || '').trim();
    const strokeAnimationUrl = String(w.strokeAnimationUrl || w.stroke_animation_url || '').trim();
    const svgPath = String(w.svgPath || w.svg_path || '').trim();
    const strokeOrderSteps = String(w.strokeOrderSteps || w.stroke_order_steps || w.StrokeOrderSteps || '').trim();
    const audioUrl = String(w.audioUrl || w.audio_url || w.AudioUrl || w.audio || w.Audio || '').trim();
    return {
      ...w,
      lessonId,
      lesson_id: lessonId,
      order,
      character,
      pinyin,
      meaning,
      strokeCount,
      stroke_count: strokeCount,
      radical,
      strokeAnimationUrl,
      stroke_animation_url: strokeAnimationUrl,
      svgPath,
      svg_path: svgPath,
      strokeOrderSteps,
      stroke_order_steps: strokeOrderSteps,
      audioUrl,
      audio_url: audioUrl
    };
  }

  function normalizeVocabularyRow(v, idx) {
    if (!v || typeof v !== 'object') return v;
    const lessonId = String(v.lessonId || v.lesson_id || v.LessonId || v['Lesson ID'] || '').trim();
    const order = Number(v.order || v.Order || v.sort_order || v.order_num) || idx + 1;
    const character = String(v.character || v.Character || v.word || v.chinese || '').trim();
    const pinyin = String(v.pinyin || v.Pinyin || '').trim();
    const meaning = String(v.meaning || v.Meaning || v.english || '').trim();
    const audio = String(v.audio || v.Audio || v.audioUrl || v.audio_url || '').trim();
    const rawVoice = String(v.audioVoice || v.audio_voice || '').trim().toLowerCase();
    const audioVoice = rawVoice === 'male' ? 'male' : rawVoice === 'female' ? 'female' : '';
    return {
      ...v,
      lessonId,
      lesson_id: lessonId,
      order,
      character,
      pinyin,
      meaning,
      audio,
      audioUrl: audio,
      audio_url: audio,
      audioVoice,
      audio_voice: audioVoice
    };
  }

  function normalizePronunciationRow(p, idx) {
    if (!p || typeof p !== 'object') return p;
    const lessonId = String(p.lessonId || p.lesson_id || p.LessonId || p['Lesson ID'] || '').trim();
    const order = Number(p.order || p.Order || p.sort_order || p.order_num) || idx + 1;
    const chinese = String(p.chinese || p.Chinese || p.text || '').trim();
    const pinyin = String(p.pinyin || p.Pinyin || '').trim();
    const meaning = String(p.meaning || p.Meaning || '').trim();
    const focus = String(p.focus || p.Focus || '').trim();
    const audioUrl = String(p.audioUrl || p.audio_url || p.AudioUrl || p.audio || p.Audio || '').trim();
    const rawVoice = String(p.audioVoice || p.audio_voice || '').trim().toLowerCase();
    const audioVoice = rawVoice === 'male' ? 'male' : rawVoice === 'female' ? 'female' : '';
    return {
      ...p,
      lessonId,
      lesson_id: lessonId,
      order,
      chinese,
      pinyin,
      meaning,
      focus,
      audioUrl,
      audio_url: audioUrl,
      audioVoice,
      audio_voice: audioVoice
    };
  }

  const BONUS_DOWNLOADABLE_EXT_RE = /\.(pdf|docx?|txt|rtf|odt|zip)$/i;

  function normalizeBonusRow(b, idx) {
    if (!b || typeof b !== 'object') return b;
    const lessonId = String(b.lessonId || b.lesson_id || b.LessonId || b['Lesson ID'] || '').trim();
    const order = Number(b.order || b.Order || b.sort_order || b.order_num) || idx + 1;
    const rawCat = String(b.category || b.Category || b.type || b.Type || 'note').trim().toLowerCase();
    const category =
      rawCat === 'video' || rawCat === 'videos'
        ? 'video'
        : rawCat === 'image' || rawCat === 'images' || rawCat === 'photo'
        ? 'image'
        : rawCat === 'file' || rawCat === 'files' || rawCat === 'document' || rawCat === 'doc' || rawCat === 'pdf'
        ? 'file'
        : 'note';
    const title = String(b.title || b.Title || '').trim();
    const description = String(b.description || b.Description || b.caption || '').trim();
    const url = String(b.url || b.URL || b.fileUrl || b.file_url || b.mediaUrl || b.media_url || '').trim();
    const filename = String(b.filename || b.fileName || b.file_name || '').trim();
    const mimeType = String(b.mimeType || b.mime_type || '').trim();
    const content = String(b.content || b.Content || b.text || b.note || '').trim();
    return {
      ...b,
      lessonId,
      lesson_id: lessonId,
      order,
      category,
      title,
      description,
      url,
      filename,
      mimeType,
      content
    };
  }

  function isAllowedBonusDownloadFile(item) {
    if (!item || item.category !== 'file') return false;
    const fname = String(item.filename || '').trim();
    const cleanUrl = String(item.url || '').split('#')[0].split('?')[0].trim();
    const mime = String(item.mimeType || '').toLowerCase();
    if (fname && BONUS_DOWNLOADABLE_EXT_RE.test(fname)) return true;
    if (cleanUrl && BONUS_DOWNLOADABLE_EXT_RE.test(cleanUrl)) return true;
    if (
      mime.includes('pdf') ||
      mime.includes('msword') ||
      mime.includes('wordprocessingml') ||
      mime.includes('opendocument.text') ||
      mime.includes('rtf') ||
      mime === 'text/plain' ||
      mime.includes('zip')
    ) {
      return true;
    }
    return false;
  }

  function getBonusFileExtensionLabel(item) {
    const src = String(item?.filename || item?.url || '').split('#')[0].split('?')[0];
    const m = src.match(/\.([a-z0-9]{2,5})$/i);
    if (m && m[1]) return m[1].toUpperCase();
    const mime = String(item?.mimeType || '').toLowerCase();
    if (mime.includes('pdf')) return 'PDF';
    if (mime.includes('zip')) return 'ZIP';
    if (mime.includes('wordprocessingml')) return 'DOCX';
    if (mime.includes('msword')) return 'DOC';
    if (mime.includes('rtf')) return 'RTF';
    if (mime.includes('opendocument')) return 'ODT';
    if (mime.includes('text/plain')) return 'TXT';
    return 'DOC';
  }

  function getLessonBonusItems(lesson) {
    if (!lesson || !lesson.id) {
      return { all: [], videos: [], images: [], files: [], notes: [] };
    }
    const matched = (allBonus || [])
      .filter((b) => b && isSameLessonId(b.lessonId, lesson.id))
      .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));

    const videos = [];
    const images = [];
    const files = [];
    const notes = [];

    matched.forEach((item) => {
      if (item.category === 'video' && item.url) {
        videos.push(item);
      } else if (item.category === 'image' && item.url) {
        images.push(item);
      } else if (item.category === 'file' && item.url && isAllowedBonusDownloadFile(item)) {
        files.push(item);
      } else if (item.category === 'note' && (item.content || item.title || item.description)) {
        notes.push(item);
      }
    });

    return {
      all: [...videos, ...images, ...files, ...notes],
      videos,
      images,
      files,
      notes
    };
  }

  function getLessonCourse(lesson) {
    if (!lesson || typeof lesson !== 'object') return 'HSK 2';
    if (window.LinguaAuth && typeof window.LinguaAuth.getLessonCourseName === 'function') {
      return window.LinguaAuth.getLessonCourseName(lesson);
    }
    const raw = String(lesson.course || lesson.courseName || lesson.category || '').trim();
    if (raw) return normalizeCourseName(raw);
    return 'HSK 2';
  }

  function getCategoryKey(lesson) {
    return courseKeySlug(getLessonCourse(lesson));
  }

  function getSiteConfigForLessons() {
    const cands = [];
    try {
      if (window.LinguaAuth && typeof window.LinguaAuth.getSiteConfig === 'function') {
        const cfg = window.LinguaAuth.getSiteConfig();
        if (cfg && typeof cfg === 'object') cands.push(cfg);
      }
      if (window.LinguaBackend && typeof window.LinguaBackend.getCachedSiteConfig === 'function') {
        const bcfg = window.LinguaBackend.getCachedSiteConfig();
        if (bcfg && typeof bcfg === 'object') cands.push(bcfg);
      }
      if (typeof window !== 'undefined' && window.__INITIAL_SITE_CONFIG_CACHE__ && typeof window.__INITIAL_SITE_CONFIG_CACHE__ === 'object') {
        cands.push(window.__INITIAL_SITE_CONFIG_CACHE__);
      }
      if (typeof localStorage !== 'undefined') {
        const pubRaw = localStorage.getItem('linguapath_pub_cache_site_config_v1');
        if (pubRaw) {
          const p = JSON.parse(pubRaw);
          if (p?.config && typeof p.config === 'object') cands.push(p.config);
        }
        const rawCfg = localStorage.getItem('linguapath_site_config_v1');
        if (rawCfg) {
          const c = JSON.parse(rawCfg);
          if (c && typeof c === 'object') cands.push(c);
        }
        const rawOverlay = localStorage.getItem('linguapath_excel_overlay_v1');
        if (rawOverlay) {
          const ov = JSON.parse(rawOverlay);
          if (ov?.siteConfig && typeof ov.siteConfig === 'object') cands.push(ov.siteConfig);
        }
      }
    } catch (_) {}
    if (!cands.length) return null;
    const toMs = (v) => {
      if (!v) return 0;
      if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
      if (typeof v === 'object' && typeof v.seconds === 'number') return v.seconds * 1000;
      const p = Date.parse(String(v));
      return Number.isFinite(p) ? p : 0;
    };
    const score = (c) => {
      let s = 0;
      if (Array.isArray(c?.subjects) && c.subjects.length) s += 2;
      if (c?.courseSubjects && typeof c.courseSubjects === 'object' && Object.keys(c.courseSubjects).length) s += 2;
      if (Array.isArray(c?.courses) && c.courses.length) s += 1;
      return s;
    };
    cands.sort((a, b) => {
      const diff = toMs(b?.updatedAt) - toMs(a?.updatedAt);
      if (diff !== 0) return diff;
      return score(b) - score(a);
    });
    const best = cands[0] || null;
    if (!best) return null;
    const merged = Object.assign({}, best);
    if (!Array.isArray(merged.subjects)) {
      const withSubjects = cands.find((c) => Array.isArray(c?.subjects) && c.subjects.length > 0);
      if (withSubjects) merged.subjects = withSubjects.subjects;
    }
    if (!merged.courseSubjects || typeof merged.courseSubjects !== 'object') {
      const withCourseSubjects = cands.find(
        (c) => c?.courseSubjects && typeof c.courseSubjects === 'object' && Object.keys(c.courseSubjects).length > 0
      );
      if (withCourseSubjects) merged.courseSubjects = withCourseSubjects.courseSubjects;
    }
    if (!Array.isArray(merged.courses) || !merged.courses.length) {
      const withCourses = cands.find((c) => Array.isArray(c?.courses) && c.courses.length > 0);
      if (withCourses) merged.courses = withCourses.courses;
    }
    return merged;
  }

  function isCourseHiddenForStudents(courseName) {
    const slug = courseKeySlug(normalizeCourseName(courseName));
    if (!slug) return false;
    const siteCfg = getSiteConfigForLessons();
    const hiddenList = Array.isArray(siteCfg?.hiddenCourses) ? siteCfg.hiddenCourses : [];
    return hiddenList.some((c) => courseKeySlug(c) === slug);
  }

  function isLessonOwnFlagVisible(lesson) {
    if (!lesson || typeof lesson !== 'object') return false;
    const rawOwn =
      lesson.showInLessonPage !== undefined
        ? lesson.showInLessonPage
        : lesson.show_in_lesson_page !== undefined
        ? lesson.show_in_lesson_page
        : lesson['Show In Lesson Page'];
    if (rawOwn !== undefined && rawOwn !== null && String(rawOwn).trim() !== '') {
      return parseLessonShowInLessonPage(rawOwn, true);
    }
    const id = String(lesson.id || lesson.lessonId || '').trim();
    const catMap = window.LinguaAuth?.getState?.()?.lessonCatalog || null;
    if (id && catMap) {
      const catEntry = catMap[id] || catMap[id.replace(/[^a-zA-Z0-9_\-]+/g, '-')];
      if (catEntry && typeof catEntry.showInLessonPage === 'boolean') {
        return catEntry.showInLessonPage;
      }
    }
    return true;
  }

  function isLessonVisibleForStudents(lesson) {
    if (!lesson || typeof lesson !== 'object') return false;
    if (!isLessonOwnFlagVisible(lesson)) return false;
    return !isCourseHiddenForStudents(getLessonCourse(lesson));
  }

  function getVisibleLessonsList() {
    return (allLessons || []).filter(isLessonVisibleForStudents);
  }

  function normalizeSubjectSlug(raw) {
    if (window.LinguaBackend && typeof window.LinguaBackend.normalizeSubjectId === 'function') {
      return window.LinguaBackend.normalizeSubjectId(raw);
    }
    return String(raw || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  }

  function getConfiguredSubjectsForLessons() {
    const siteCfg = getSiteConfigForLessons();
    if (window.LinguaBackend && typeof window.LinguaBackend.getConfiguredSubjects === 'function') {
      return window.LinguaBackend.getConfiguredSubjects(siteCfg, { includeHidden: true });
    }
    return [
      { id: 'chinese', name: 'Chinese', nativeGlyph: '汉语', status: 'active', hidden: false, eyebrow: 'Structured HSK Curriculum', subtitle: 'Select your course from the sidebar menu—explore HSK 2 and practice with video lessons, interactive quizzes, stroke-order writing, and pronunciation checks.' }
    ];
  }

  function getActiveSubjectMeta() {
    const list = getConfiguredSubjectsForLessons();
    const target = normalizeSubjectSlug(activeSubjectId) || 'chinese';
    const matched = list.find((s) => s.id === target);
    if (matched) return matched;
    if (target !== 'chinese') {
      const label = target
        .split('-')
        .filter(Boolean)
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join(' ');
      return { id: target, name: label || target, status: 'active' };
    }
    return list.find((s) => s.id === 'chinese') || list[0] || { id: 'chinese', name: 'Chinese', status: 'active' };
  }

  function getCourseSubject(courseName) {
    const siteCfg = getSiteConfigForLessons();
    if (window.LinguaBackend && typeof window.LinguaBackend.getCourseSubjectId === 'function') {
      return window.LinguaBackend.getCourseSubjectId(courseName, siteCfg);
    }
    return 'chinese';
  }

  function getLessonSubject(lesson) {
    const siteCfg = getSiteConfigForLessons();
    if (window.LinguaBackend && typeof window.LinguaBackend.getLessonSubjectId === 'function') {
      return window.LinguaBackend.getLessonSubjectId(lesson, siteCfg);
    }
    return getCourseSubject(getLessonCourse(lesson));
  }

  function updateLessonsSubjectHero() {
    const meta = getActiveSubjectMeta();
    const name = String(meta?.name || 'Chinese').trim() || 'Chinese';
    const isChinese = normalizeSubjectSlug(meta?.id || 'chinese') === 'chinese';

    const eyebrowEl = document.getElementById('lessonsHeroEyebrow');
    if (eyebrowEl) {
      eyebrowEl.textContent = meta?.eyebrow || (isChinese ? 'Structured HSK Curriculum' : `${name} Curriculum`);
    }

    const titleEl = document.getElementById('lessonsHeroTitle');
    if (titleEl) {
      titleEl.textContent = `${name} Lessons & Courses`;
    }

    const subtitleEl = document.getElementById('lessonsHeroSubtitle');
    if (subtitleEl) {
      if (isChinese) {
        subtitleEl.innerHTML = 'Select your course from the sidebar menu—explore <strong>HSK 2</strong> and practice with video lessons, interactive quizzes, stroke-order writing, and pronunciation checks.';
      } else {
        subtitleEl.textContent = meta?.description || `Select your ${name} course from the sidebar menu to browse all published lessons and practice materials.`;
      }
    }

    try {
      document.title = isChinese
        ? 'Chinese Lessons & HSK Courses - JiedeEdu Mandarin'
        : `${name} Lessons & Courses - JiedeEdu`;
    } catch (_) {}
  }

  function computeCoursesList() {
    const result = [];
    const seen = new Set();
    const targetSubject = normalizeSubjectSlug(activeSubjectId) || 'chinese';
    const pushCourse = (name, courseSubjectOverride) => {
      const raw = String(name || '').trim();
      if (!raw) return;
      const norm = normalizeCourseName(raw);
      const slug = courseKeySlug(norm);
      if (!slug || seen.has(slug)) return;
      if (isCourseHiddenForStudents(norm)) return;
      const resolvedSubject = courseSubjectOverride
        ? (normalizeSubjectSlug(courseSubjectOverride) || 'chinese')
        : getCourseSubject(norm);
      if (resolvedSubject !== targetSubject) return;
      seen.add(slug);
      result.push(norm);
    };
    const siteCfg = getSiteConfigForLessons();
    const hasConfiguredCourses = Boolean(siteCfg && Array.isArray(siteCfg.courses) && siteCfg.courses.length);
    if (hasConfiguredCourses) {
      siteCfg.courses.forEach((c) => pushCourse(c));
    } else if (targetSubject === 'chinese' && (!allLessons || !allLessons.length)) {
      BASE_COURSES.forEach((c) => pushCourse(c, 'chinese'));
    }
    (allLessons || []).filter(isLessonOwnFlagVisible).forEach((l) => {
      pushCourse(getLessonCourse(l), getLessonSubject(l));
    });
    if (!result.length && targetSubject === 'chinese' && !hasConfiguredCourses && (!allLessons || !allLessons.length)) {
      BASE_COURSES.forEach((c) => pushCourse(c, 'chinese'));
    }
    return result;
  }

  function getLessonExerciseCountLocal(lessonId) {
    if (!lessonId) return 0;
    if (Array.isArray(allExercises) && allExercises.length > 0) {
      return allExercises.filter((ex) => isSameLessonId(ex.lessonId, lessonId)).length;
    }
    if (loadedFromStoreOrRepo) return 0;
    if (window.LinguaAuth && typeof window.LinguaAuth.getLessonExerciseCount === 'function') {
      return window.LinguaAuth.getLessonExerciseCount(lessonId);
    }
    return 0;
  }

  function lessonHasExercisesLocal(lesson) {
    if (!lesson) return false;
    const id = typeof lesson === 'string' ? lesson : String(lesson.id || lesson.lessonId || '');
    if (loadedFromStoreOrRepo) {
      return (allExercises || []).some((ex) => isSameLessonId(ex.lessonId, id));
    }
    if (window.LinguaAuth && typeof window.LinguaAuth.lessonHasExercises === 'function') {
      return window.LinguaAuth.lessonHasExercises(lesson);
    }
    return (allExercises || []).some((ex) => isSameLessonId(ex.lessonId, id));
  }

  function courseHasExercisesLocal(courseName) {
    const norm = normalizeCourseName(courseName);
    const targetSlug = courseKeySlug(norm);
    if (!targetSlug) return false;
    if (loadedFromStoreOrRepo) {
      const courseLessonIds = (allLessons || [])
        .filter((l) => courseKeySlug(getLessonCourse(l)) === targetSlug)
        .map((l) => l.id);
      return courseLessonIds.some((lid) => (allExercises || []).some((ex) => isSameLessonId(ex.lessonId, lid)));
    }
    if (window.LinguaAuth && typeof window.LinguaAuth.courseHasExercises === 'function') {
      return window.LinguaAuth.courseHasExercises(norm);
    }
    return true;
  }

  function getCoursePricingInfo(courseName) {
    const norm = normalizeCourseName(courseName);
    const targetSlug = courseKeySlug(norm);
    let price = null;

    if (window.LinguaAuth && typeof window.LinguaAuth.getCoursePrice === 'function') {
      const apiPrice = window.LinguaAuth.getCoursePrice(norm);
      if (apiPrice !== null && apiPrice !== undefined && Number.isFinite(Number(apiPrice)) && Number(apiPrice) >= 0) {
        price = Math.round(Number(apiPrice));
      }
    }

    const readPriceFromMap = (map, positiveOnly = false) => {
      if (!map || typeof map !== 'object') return null;
      for (const [c, p] of Object.entries(map)) {
        if (courseKeySlug(c) === targetSlug) {
          const parsed = typeof p === 'string' ? Number(p.replace(/,/g, '').trim()) : Number(p);
          if (p !== undefined && p !== null && Number.isFinite(parsed) && (positiveOnly ? parsed > 0 : parsed >= 0)) {
            return Math.round(parsed);
          }
        }
      }
      return null;
    };

    const readCachedConfigsByNewest = () => {
      const list = [];
      try {
        if (typeof window !== 'undefined' && window.__INITIAL_SITE_CONFIG_CACHE__ && typeof window.__INITIAL_SITE_CONFIG_CACHE__ === 'object') {
          list.push(window.__INITIAL_SITE_CONFIG_CACHE__);
        }
        if (typeof localStorage !== 'undefined') {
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
        }
      } catch (_) {}
      const toMs = (v) => {
        if (!v) return 0;
        if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
        if (typeof v === 'object' && typeof v.seconds === 'number') return v.seconds * 1000;
        const p = Date.parse(String(v));
        return Number.isFinite(p) ? p : 0;
      };
      return list.sort((a, b) => toMs(b?.updatedAt) - toMs(a?.updatedAt));
    };

    if (price === null) {
      for (const cfg of readCachedConfigsByNewest()) {
        const candidate = readPriceFromMap(cfg?.coursePrices, false);
        if (candidate !== null) {
          price = candidate;
          break;
        }
      }
    }

    if (price === null) {
      price = targetSlug.includes('hsk2') ? 280000 : 100;
    }

    let practicePrice = null;
    if (window.LinguaAuth && typeof window.LinguaAuth.getCoursePracticePrice === 'function') {
      const apiPrac = window.LinguaAuth.getCoursePracticePrice(norm);
      if (Number.isFinite(Number(apiPrac)) && Number(apiPrac) > 0) {
        practicePrice = Math.round(Number(apiPrac));
      }
    }
    if (practicePrice === null) {
      for (const cfg of readCachedConfigsByNewest()) {
        const candidate = readPriceFromMap(cfg?.coursePracticePrices, true);
        if (candidate !== null) {
          practicePrice = candidate;
          break;
        }
      }
    }
    if (practicePrice === null) {
      const fallbackPrac =
        window.LinguaAuth && typeof window.LinguaAuth.getPracticePrice === 'function'
          ? window.LinguaAuth.getPracticePrice()
          : 55000;
      practicePrice = Number.isFinite(Number(fallbackPrac)) && Number(fallbackPrac) > 0 ? Math.round(Number(fallbackPrac)) : 55000;
    }

    const readIntroVideoFromMap = (map) => {
      if (!map || typeof map !== 'object') return null;
      for (const [c, u] of Object.entries(map)) {
        if (courseKeySlug(c) === targetSlug && typeof u === 'string') {
          const clean = u.trim();
          if (clean) return clean;
        }
      }
      return null;
    };

    let introVideoUrl = '';
    if (window.LinguaAuth && typeof window.LinguaAuth.getCourseIntroVideo === 'function') {
      introVideoUrl = String(window.LinguaAuth.getCourseIntroVideo(norm) || '').trim();
    } else if (window.LinguaAuth && typeof window.LinguaAuth.getSiteConfig === 'function') {
      const sc = window.LinguaAuth.getSiteConfig();
      introVideoUrl = readIntroVideoFromMap(sc?.courseIntroVideos) || '';
    }
    if (!introVideoUrl) {
      const authHasMap =
        window.LinguaAuth &&
        typeof window.LinguaAuth.getSiteConfig === 'function' &&
        window.LinguaAuth.getSiteConfig()?.courseIntroVideos &&
        typeof window.LinguaAuth.getSiteConfig().courseIntroVideos === 'object';
      if (!authHasMap) {
        for (const cfg of readCachedConfigsByNewest()) {
          const cand = readIntroVideoFromMap(cfg?.courseIntroVideos);
          if (cand !== null) {
            introVideoUrl = cand;
            break;
          }
        }
      }
    }

    const hasExercises = courseHasExercisesLocal(norm);
    const accessMode = window.LinguaAuth && typeof window.LinguaAuth.getCourseAccessMode === 'function'
      ? window.LinguaAuth.getCourseAccessMode(norm)
      : (window.LinguaAuth && typeof window.LinguaAuth.hasCourseAccess === 'function' && window.LinguaAuth.hasCourseAccess(norm) ? 'full' : 'none');
    return {
      courseName: norm,
      price,
      practicePrice,
      introVideoUrl,
      hasExercises,
      accessMode,
      unlocked: accessMode === 'full',
      isPracticeOnly: accessMode === 'practice'
    };
  }

  // Speak Chinese speech synthesis
  function speakChinese(text, rate = 0.85, onEnd = null) {
    if (!text || typeof window === 'undefined') {
      if (typeof onEnd === 'function') onEnd();
      return;
    }
    const cleanRate = Number(rate) > 0 ? Number(rate) : 0.85;
    if (window.LinguaAudio && typeof window.LinguaAudio.speak === 'function') {
      window.LinguaAudio.speak(text, null, onEnd, cleanRate);
      return;
    }
    try {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = 'zh-CN';
      utterance.rate = cleanRate;
      if (typeof onEnd === 'function') {
        utterance.onend = onEnd;
        utterance.onerror = onEnd;
      }
      window.speechSynthesis.speak(utterance);
    } catch (e) {
      console.warn("TTS error:", e);
      if (typeof onEnd === 'function') onEnd();
    }
  }

  function playUploadedAudioUrl(rawUrl, rate = 1.0, onEnd = null, textFallback = '') {
    const cleanRaw = String(rawUrl || '').trim();
    const cleanFallback = String(textFallback || '').trim();
    const resolved = cleanRaw ? backendAssetUrl(cleanRaw) : '';
    const rawRate = Number(rate);
    const cleanRate = Number.isFinite(rawRate) && rawRate > 0 ? Math.max(0.4, Math.min(2.0, rawRate)) : 1.0;

    if (typeof window === 'undefined') {
      if (typeof onEnd === 'function') onEnd();
      return;
    }

    if (!resolved) {
      if (cleanFallback) {
        speakChinese(cleanFallback, cleanRate, onEnd);
      } else if (typeof onEnd === 'function') {
        onEnd();
      }
      return;
    }

    if (window.LinguaAudio && typeof window.LinguaAudio.playFile === 'function') {
      window.LinguaAudio.playFile(resolved, cleanFallback, null, onEnd, { playbackRate: cleanRate });
      return;
    }

    try {
      if (window.LinguaAudio && typeof window.LinguaAudio.stop === 'function') {
        window.LinguaAudio.stop();
      }
      const audio = new Audio(resolved);
      audio.playbackRate = cleanRate;
      let finished = false;
      const done = () => {
        if (finished) return;
        finished = true;
        if (typeof onEnd === 'function') onEnd();
      };
      audio.onended = done;
      audio.onerror = () => {
        if (window.LinguaBackend && typeof window.LinguaBackend.tryNextMediaFallback === 'function') {
          if (window.LinguaBackend.tryNextMediaFallback(audio, resolved)) {
            audio.playbackRate = cleanRate;
            audio.play().catch(() => {
              if (cleanFallback) speakChinese(cleanFallback, cleanRate, done);
              else done();
            });
            return;
          }
        }
        if (cleanFallback) speakChinese(cleanFallback, cleanRate, done);
        else done();
      };
      audio.play().catch(() => {
        if (cleanFallback) speakChinese(cleanFallback, cleanRate, done);
        else done();
      });
    } catch (_) {
      if (cleanFallback) speakChinese(cleanFallback, cleanRate, onEnd);
      else if (typeof onEnd === 'function') onEnd();
    }
  }

  // Sound Chimes using Web Audio API
  function playSound(type) {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const actx = new AudioCtx();
      const osc = actx.createOscillator();
      const gain = actx.createGain();
      osc.connect(gain);
      gain.connect(actx.destination);

      if (type === 'correct') {
        osc.type = 'sine';
        osc.frequency.setValueAtTime(523.25, actx.currentTime); // C5
        osc.frequency.setValueAtTime(659.25, actx.currentTime + 0.1); // E5
        osc.frequency.setValueAtTime(783.99, actx.currentTime + 0.2); // G5
        gain.gain.setValueAtTime(0.2, actx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, actx.currentTime + 0.5);
        osc.start();
        osc.stop(actx.currentTime + 0.5);
      } else if (type === 'incorrect') {
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(260, actx.currentTime);
        osc.frequency.setValueAtTime(200, actx.currentTime + 0.15);
        gain.gain.setValueAtTime(0.2, actx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, actx.currentTime + 0.4);
        osc.start();
        osc.stop(actx.currentTime + 0.4);
      }
    } catch (e) {
      // Ignore audio context errors if blocked
    }
  }

  // --- SheetJS Data Loader ---
  let loadedFromStoreOrRepo = false;

  function shouldSkipAdminDraftForLessons() {
    try {
      const authState = window.LinguaAuth && typeof window.LinguaAuth.getState === 'function' ? window.LinguaAuth.getState() : null;
      return !Boolean(authState && authState.isAdmin);
    } catch (_) {
      return true;
    }
  }

  async function loadLessonsWorkbook(opts = {}) {
    let loaded = false;
    const effectiveOpts = Object.assign({}, opts, {
      skipDraft: opts.skipDraft !== undefined ? Boolean(opts.skipDraft) : shouldSkipAdminDraftForLessons()
    });

    // Strategy 0: Shared Excel Content Store (Local Admin Draft -> D1/Server Excel -> .xlsx -> .json)
    if (window.LinguaContentStore && typeof window.LinguaContentStore.loadLessonsWorkbook === 'function') {
      try {
        const storeRes = await window.LinguaContentStore.loadLessonsWorkbook(effectiveOpts);
        const src = String(storeRes?.source || '');
        const validSource =
          window.LinguaContentStore && typeof window.LinguaContentStore.isValidContentSource === 'function'
            ? window.LinguaContentStore.isValidContentSource(src)
            : src.indexOf('cloudflare-d1') === 0 || ['local-draft', 'xlsx', 'json', 'excel-ahead', 'excel'].includes(src);
        if (storeRes && storeRes.sheets && validSource) {
          allLessons = Array.isArray(storeRes.sheets.Lessons) ? storeRes.sheets.Lessons : [];
          allExercises = Array.isArray(storeRes.sheets.Exercises) ? storeRes.sheets.Exercises : [];
          allWriting = Array.isArray(storeRes.sheets.Writing) ? storeRes.sheets.Writing : [];
          allVocabulary = Array.isArray(storeRes.sheets.Vocabulary) ? storeRes.sheets.Vocabulary : [];
          allPronunciation = Array.isArray(storeRes.sheets.Pronunciation) ? storeRes.sheets.Pronunciation : [];
          allBonus = Array.isArray(storeRes.sheets.Bonus) ? storeRes.sheets.Bonus : [];
          loaded = true;
          loadedFromStoreOrRepo = true;
          const loadedStampStr = String(storeRes.updatedAt || '').trim();
          const loadedStampMs = Date.parse(loadedStampStr);
          if (effectiveOpts.forceNetwork && Number.isFinite(loadedStampMs) && loadedStampMs > 0) {
            lastAppliedLessonsUpdatedMs = loadedStampMs;
            lastLoadedLessonsUpdatedAt = loadedStampStr;
          } else if (Number.isFinite(loadedStampMs) && loadedStampMs > lastAppliedLessonsUpdatedMs) {
            lastAppliedLessonsUpdatedMs = loadedStampMs;
            lastLoadedLessonsUpdatedAt = loadedStampStr;
          } else if (loadedStampStr && !lastLoadedLessonsUpdatedAt) {
            lastLoadedLessonsUpdatedAt = loadedStampStr;
          }
          if (storeRes.source !== 'local-draft') {
            try {
              localStorage.removeItem('linguapath_custom_lessons');
            } catch (_) {}
          }
        }
      } catch (err) {
        console.warn("LinguaContentStore lessons load note:", err);
      }
    }

    // Strategy 1: Direct Binary Excel Parsing via SheetJS (XLSX)
    if (!loaded && typeof XLSX !== 'undefined') {
      try {
        const res = await fetch('data/lessons.xlsx?t=' + Date.now());
        if (res.ok) {
          const buf = await res.arrayBuffer();
          lessonsWorkbook = XLSX.read(buf, { type: 'array' });
          allLessons = lessonsWorkbook.SheetNames.includes('Lessons')
            ? XLSX.utils.sheet_to_json(lessonsWorkbook.Sheets['Lessons'], { defval: '' })
            : [];
          allExercises = lessonsWorkbook.SheetNames.includes('Exercises')
            ? XLSX.utils.sheet_to_json(lessonsWorkbook.Sheets['Exercises'], { defval: '' })
            : [];
          allWriting = lessonsWorkbook.SheetNames.includes('Writing')
            ? XLSX.utils.sheet_to_json(lessonsWorkbook.Sheets['Writing'], { defval: '' })
            : [];
          allVocabulary = lessonsWorkbook.SheetNames.includes('Vocabulary')
            ? XLSX.utils.sheet_to_json(lessonsWorkbook.Sheets['Vocabulary'], { defval: '' })
            : [];
          allPronunciation = lessonsWorkbook.SheetNames.includes('Pronunciation')
            ? XLSX.utils.sheet_to_json(lessonsWorkbook.Sheets['Pronunciation'], { defval: '' })
            : [];
          allBonus = lessonsWorkbook.SheetNames.includes('Bonus')
            ? XLSX.utils.sheet_to_json(lessonsWorkbook.Sheets['Bonus'], { defval: '' })
            : [];
          loaded = true;
          loadedFromStoreOrRepo = true;
        }
      } catch (err) {
        console.warn("Direct XLSX load note:", err);
      }
    }

    // Strategy 2: Static lessons.json fallback
    if (!loaded) {
      try {
        const res = await fetch('data/lessons.json?t=' + Date.now());
        const ct = res && res.headers ? String(res.headers.get('content-type') || '') : '';
        if (res.ok && !/text\/html/i.test(ct)) {
          const data = await res.json();
          if (data && data.sheets) {
            allLessons = Array.isArray(data.sheets.Lessons) ? data.sheets.Lessons : [];
            allExercises = Array.isArray(data.sheets.Exercises) ? data.sheets.Exercises : [];
            allWriting = Array.isArray(data.sheets.Writing) ? data.sheets.Writing : [];
            allVocabulary = Array.isArray(data.sheets.Vocabulary) ? data.sheets.Vocabulary : [];
            allPronunciation = Array.isArray(data.sheets.Pronunciation) ? data.sheets.Pronunciation : [];
            allBonus = Array.isArray(data.sheets.Bonus) ? data.sheets.Bonus : [];
            loaded = true;
            loadedFromStoreOrRepo = true;
            const jsonStampStr = String(data.updatedAt || '').trim();
            const jsonStampMs = Date.parse(jsonStampStr);
            if (Number.isFinite(jsonStampMs) && jsonStampMs > lastAppliedLessonsUpdatedMs) {
              lastAppliedLessonsUpdatedMs = jsonStampMs;
              lastLoadedLessonsUpdatedAt = jsonStampStr;
            } else if (jsonStampStr && !lastLoadedLessonsUpdatedAt) {
              lastLoadedLessonsUpdatedAt = jsonStampStr;
            }
          }
        }
      } catch (err) {
        console.warn("Static lessons.json load note:", err);
      }
    }

    // Strictly never inject synthetic fallback lessons/exercises/writing if all sources fail
    if (!loaded) {
      allLessons = [];
      allExercises = [];
      allWriting = [];
      allVocabulary = [];
      allPronunciation = [];
      allBonus = [];
    }

    // Normalize all rows to support camelCase, snake_case, and clean IDs
    allLessons = (allLessons || []).map(normalizeLessonRow);
    allExercises = (allExercises || []).map(normalizeExerciseRow);
    allWriting = (allWriting || []).map(normalizeWritingRow);
    allVocabulary = (allVocabulary || []).map(normalizeVocabularyRow);
    allPronunciation = (allPronunciation || []).map(normalizePronunciationRow);
    allBonus = (allBonus || []).map(normalizeBonusRow);
    bonusSheetHydrated = true;
    lessonsHydrated = true;

    // Apply any saved local pricing overrides onto in-memory lessons
    applyLocalPricingOverrides(allLessons);

    // Sync active lessons & exercises registry with LinguaAuth so deleted lesson passes, exercise gates & XP map update cleanly
    if (loadedFromStoreOrRepo && window.LinguaAuth) {
      if (typeof window.LinguaAuth.setLessonXpMap === 'function') {
        window.LinguaAuth.setLessonXpMap(allLessons);
      }
      if (typeof window.LinguaAuth.syncValidLessonIds === 'function') {
        window.LinguaAuth.syncValidLessonIds(allLessons, {
          allowEmpty: true,
          exercises: allExercises,
          updatedAt: lastLoadedLessonsUpdatedAt
        });
      }
    }
  }

  function getLocalPricingOverrides() {
    try {
      const raw = localStorage.getItem('linguapath_local_lesson_pricing');
      return raw ? JSON.parse(raw) : {};
    } catch (e) {
      return {};
    }
  }

  function applyLocalPricingOverrides(list) {
    const localMap = getLocalPricingOverrides();
    if (!Array.isArray(list)) return;
    const catMap = window.LinguaAuth?.getState?.()?.lessonCatalog || null;
    const defLessonPrice = window.LinguaAuth?.getDefaultLessonPrice?.() || 75000;
    const defPracPrice = window.LinguaAuth?.getDefaultPracticePrice?.() || 55000;
    const legacyCutoff = Date.parse('2026-11-30T00:00:00.000Z');
    list.forEach((l) => {
      const id = String(l.id || '').trim();
      const catEntry = id && catMap ? (catMap[id] || catMap[id.replace(/[^a-zA-Z0-9_\-]+/g, '-')]) : null;
      if (catEntry) {
        const catMs = catEntry.updatedAt ? Date.parse(catEntry.updatedAt) : 0;
        const rowMs = (l.updatedAt || l.updated_at) ? Date.parse(l.updatedAt || l.updated_at) : 0;
        const workbookMs = Math.max(Number.isFinite(rowMs) ? rowMs : 0, lastAppliedLessonsUpdatedMs || 0);
        const catIsStaleVsWorkbook = workbookMs > 0 && (!Number.isFinite(catMs) || catMs <= 0 || catMs < workbookMs);
        if (!catIsStaleVsWorkbook) {
          l.accessType = catEntry.accessType === 'paid' ? 'paid' : 'free';
          const catPriceNum = Number(catEntry.price);
          if (l.accessType === 'free') {
            l.price = 0;
          } else if (Number.isFinite(catPriceNum) && catPriceNum > 0) {
            l.price = Math.round(catPriceNum);
          } else if (!(Number(l.price) > 0)) {
            l.price = defLessonPrice;
          }
          if (!l._hasExplicitShowFlag && typeof catEntry.showInLessonPage === 'boolean') {
            l.showInLessonPage = catEntry.showInLessonPage;
          }
          const cp = Number(catEntry.practicePrice);
          if (Number.isFinite(cp) && cp >= 0) {
            l.practicePrice = cp === 0 && catMs > 0 && catMs < legacyCutoff ? defPracPrice : Math.round(cp);
          }
        }
        if (catEntry.xp !== undefined && Number(l.xp || 0) === 0) {
          const cxp = Number(catEntry.xp);
          if (Number.isFinite(cxp) && cxp > 0) l.xp = Math.min(1000000, Math.round(cxp));
        }
        return;
      }
      if (id && localMap[id]) {
        l.accessType = localMap[id].accessType;
        l.price = localMap[id].price;
        if (localMap[id].practicePrice !== undefined) {
          const rp = Number(localMap[id].practicePrice);
          l.practicePrice = Number.isFinite(rp) && rp >= 0 ? Math.round(rp) : 0;
        }
      }
    });
  }

  function resolveLessonPricing(lesson) {
    const id = String(lesson?.id || lesson?.lessonId || '').trim().replace(/[^a-zA-Z0-9_\-]+/g, '-');
    const courseName = getLessonCourse(lesson);
    const hasExercises = lessonHasExercisesLocal(lesson);
    const exCount = getLessonExerciseCountLocal(id);
    const defaultLessonFull = window.LinguaAuth?.getDefaultLessonPrice?.() || 75000;
    const defaultLessonPrac = window.LinguaAuth?.getDefaultPracticePrice?.() || 55000;
    const legacyCutoff = Date.parse('2026-11-30T00:00:00.000Z');
    const rawLessonPracNum =
      lesson?.practicePrice !== undefined && lesson?.practicePrice !== null && String(lesson.practicePrice).trim() !== ''
        ? Number(String(lesson.practicePrice).replace(/,/g, '').trim())
        : 0;
    const lesMs = (lesson?.updatedAt || lesson?.updated_at) ? Date.parse(lesson.updatedAt || lesson.updated_at) : 0;
    const cleanLessonPrac =
      Number.isFinite(rawLessonPracNum) && rawLessonPracNum >= 0
        ? rawLessonPracNum === 0 && lesMs > 0 && lesMs < legacyCutoff
          ? defaultLessonPrac
          : Math.round(rawLessonPracNum)
        : 0;

    if (window.LinguaAuth && typeof window.LinguaAuth.getLessonPricing === 'function') {
      const state = window.LinguaAuth.getState();
      const enriched = {
        ...lesson,
        course: courseName,
        hasExercises,
        exerciseCount: exCount
      };
      if (state.lessonCatalog && state.lessonCatalog[id]) {
        const res = window.LinguaAuth.getLessonPricing(enriched);
        const resPrac = Number(res.practicePrice);
        const pVal = Number.isFinite(resPrac) && resPrac >= 0 ? Math.round(resPrac) : cleanLessonPrac;
        return {
          ...res,
          hasExercises,
          practicePrice: pVal >= 100000 ? defaultLessonPrac : pVal
        };
      }
      const localMap = getLocalPricingOverrides();
      if (localMap[id]) {
        const localPrac = Number(localMap[id].practicePrice);
        const pVal = Number.isFinite(localPrac) && localPrac >= 0 ? Math.round(localPrac) : cleanLessonPrac;
        return {
          accessType: localMap[id].accessType === 'paid' ? 'paid' : 'free',
          price: Number(localMap[id].price) || (localMap[id].accessType === 'paid' ? defaultLessonFull : 0),
          practicePrice: pVal >= 100000 ? defaultLessonPrac : pVal,
          hasExercises
        };
      }
      const res = window.LinguaAuth.getLessonPricing(enriched);
      const resPrac = Number(res.practicePrice);
      const pVal = Number.isFinite(resPrac) && resPrac >= 0 ? Math.round(resPrac) : cleanLessonPrac;
      return {
        ...res,
        hasExercises,
        practicePrice: pVal >= 100000 ? defaultLessonPrac : pVal
      };
    }

    const rawAccess = String(lesson?.accessType || lesson?.access || '').trim().toLowerCase();
    if (rawAccess === 'free') return { accessType: 'free', price: 0, practicePrice: 0, hasExercises };
    if (rawAccess === 'paid') return { accessType: 'paid', price: Number(lesson?.price) || defaultLessonFull, practicePrice: cleanLessonPrac, hasExercises };
    return { accessType: 'paid', price: Number(lesson?.price) || defaultLessonFull, practicePrice: cleanLessonPrac, hasExercises };
  }

  function getLessonAccessTier(lesson) {
    const pricing = resolveLessonPricing(lesson);
    if (pricing.accessType === 'free') return 'full';
    if (window.LinguaAuth && typeof window.LinguaAuth.getLessonAccessMode === 'function') {
      return window.LinguaAuth.getLessonAccessMode({
        ...lesson,
        course: getLessonCourse(lesson),
        accessType: pricing.accessType,
        price: pricing.price
      });
    }
    if (window.LinguaAuth && typeof window.LinguaAuth.canAccessLesson === 'function') {
      const ok = window.LinguaAuth.canAccessLesson({
        ...lesson,
        course: getLessonCourse(lesson),
        accessType: pricing.accessType,
        price: pricing.price
      });
      return ok ? 'full' : 'none';
    }
    return 'none';
  }

  function canUserAccessLesson(lesson) {
    return getLessonAccessTier(lesson) !== 'none';
  }

  // --- Render Left Sidebar Course Menu ---
  function renderCourseSidebar() {
    const sidebar = document.getElementById('lessonsCourseSidebar');
    if (!sidebar) return;

    const courses = computeCoursesList();
    if (!courses.length) {
      activeCourseName = '';
      sidebar.innerHTML = `
        <div class="lessons-sidebar-header">
          <span class="lessons-sidebar-kicker">Courses</span>
          <h2 class="lessons-sidebar-title">Curriculum Menu</h2>
        </div>
        <div style="padding:14px 12px; color:#64748b; font-size:0.88rem;">
          No courses published yet.
        </div>
      `;
      return;
    }

    if (!courses.some((c) => courseKeySlug(c) === courseKeySlug(activeCourseName))) {
      activeCourseName = courses[0];
    }

    const visibleLessons = getVisibleLessonsList();
    const activeSubjectMeta = getActiveSubjectMeta();
    const coursesAriaLabel = `${String(activeSubjectMeta?.name || 'Subject').trim() || 'Subject'} Courses`;

    sidebar.innerHTML = `
      <div class="lessons-sidebar-header">
        <span class="lessons-sidebar-kicker">Courses</span>
        <h2 class="lessons-sidebar-title">Curriculum Menu</h2>
      </div>
      <nav class="lessons-course-nav" role="tablist" aria-label="${escapeHTML(coursesAriaLabel)}">
        ${courses
          .map((courseName) => {
            const slug = courseKeySlug(courseName);
            const count = visibleLessons.filter((l) => courseKeySlug(getLessonCourse(l)) === slug).length;
            const isActive = courseKeySlug(activeCourseName) === slug;
            const cInfo = getCoursePricingInfo(courseName);
            const mockCount = getCourseMockExamCount(courseName);
            return `
              <button
                type="button"
                class="course-nav-btn ${isActive ? 'active' : ''}"
                data-course="${escapeHTML(courseName)}"
                role="tab"
                aria-selected="${isActive ? 'true' : 'false'}"
              >
                <span class="course-nav-main">
                  <span class="course-nav-name">${escapeHTML(courseName)}</span>
                  <span class="course-nav-meta">${cInfo.unlocked ? 'Unlocked' : cInfo.isPracticeOnly ? 'Practice Only' : `${Number(cInfo.price || 0).toLocaleString('en-US')} Kyat`}${mockCount > 0 ? ` · ${mockCount} Mock Exam${mockCount === 1 ? '' : 's'}` : ''}</span>
                </span>
                <span class="course-nav-count">${count}</span>
              </button>
            `;
          })
          .join('')}
      </nav>
    `;

    sidebar.querySelectorAll('.course-nav-btn').forEach((btn) => {
      btn.onclick = () => {
        switchCourse(btn.dataset.course);
      };
    });
  }

  function getPendingKyatRequestForTarget(target) {
    if (window.LinguaAuthUI && typeof window.LinguaAuthUI.getPendingRequestForTarget === 'function') {
      return window.LinguaAuthUI.getPendingRequestForTarget(target);
    }
    const state = window.LinguaAuth && typeof window.LinguaAuth.getState === 'function' ? window.LinguaAuth.getState() : null;
    const pending = (state?.myRequests || []).filter((r) => String(r?.status || '').toLowerCase() === 'pending');
    if (!pending.length) return null;
    const lid = String(target?.lessonId || '').trim().toLowerCase();
    const cSlug = courseKeySlug(target?.courseName || '');
    if (lid) {
      const exact = pending.find((r) => String(r.lessonId || '').trim().toLowerCase() === lid);
      if (exact) return exact;
    }
    if (cSlug) {
      const matchCourse = pending.find((r) => {
        const pt = String(r.planType || '').toLowerCase();
        return (pt === 'course' || pt === 'practice_course') && courseKeySlug(r.courseName || r.lessonTitle || '') === cSlug;
      });
      if (matchCourse) return matchCourse;
    }
    return null;
  }

  function renderActiveCourseHeader(courseLessonCount) {
    const header = document.getElementById('activeCourseHeader');
    if (!header) return;

    const info = getCoursePricingInfo(activeCourseName);
    const authState = window.LinguaAuth ? window.LinguaAuth.getState() : { isAdmin: false };
    const isUnlocked = info.unlocked || Boolean(authState.isAdmin);
    const isPractice = !isUnlocked && info.isPracticeOnly;
    const pendingCourseReq = !isUnlocked ? getPendingKyatRequestForTarget({ courseName: info.courseName }) : null;
    const practicePriceFmt = Number(info.practicePrice || 55000).toLocaleString('en-US');
    const fullPriceFmt = Number(info.price || 0).toLocaleString('en-US');
    const hasCourseExercises = Boolean(info.hasExercises);

    const mockExamCount = getCourseMockExamCount(info.courseName);
    const mockExamHref = `mock-exam.html?course=${encodeURIComponent(info.courseName)}`;

    header.innerHTML = `
      <div class="course-banner-info">
        <div class="course-banner-kicker">Active Course</div>
        <h2 class="course-banner-title">${escapeHTML(info.courseName)}</h2>
        <p class="course-banner-desc">
          ${
            !lessonsHydrated && courseLessonCount === 0
              ? 'Loading published lessons…'
              : `<span class="tabular-nums">${courseLessonCount}</span> lesson${courseLessonCount === 1 ? '' : 's'} available`
          }${
            mockExamCount > 0
              ? ` · <span class="tabular-nums">${mockExamCount}</span> timed mock exam paper${mockExamCount === 1 ? '' : 's'} ready`
              : ''
          }${
            hasCourseExercises
              ? ` · Unlock full lessons (with Video) or choose <strong>Practice Only (${practicePriceFmt} Kyat)</strong> for Exercises, Writing &amp; Pronunciation.`
              : ` · Unlock full lessons (with Video, Writing &amp; Pronunciation).`
          }
        </p>
      </div>
      <div class="course-banner-actions">
        ${
          mockExamCount > 0
            ? `<a href="${escapeHTML(mockExamHref)}" class="btn course-mock-exam-btn" id="btnCourseMockExams">Mock Exam Papers (<span class="tabular-nums">${mockExamCount}</span>) →</a>`
            : ''
        }
        ${
          isUnlocked
            ? `<span class="course-unlocked-badge">✓ Full Course Unlocked</span>`
            : isPractice
            ? `<span class="course-practice-badge">✓ Practice Only Active (No Video)</span>
               <button type="button" class="btn btn-primary" id="btnUnlockFullCourse">Upgrade for Video (${escapeHTML(fullPriceFmt)} Kyat)</button>`
            : pendingCourseReq
            ? `<button type="button" class="btn lesson-button-pending" id="btnUnlockFullCourse">⏳ Verification Pending (${escapeHTML(pendingCourseReq.amountLabel || `${fullPriceFmt} Kyat`)})</button>`
            : `${
                hasCourseExercises
                  ? `<button type="button" class="btn btn-secondary" id="btnUnlockPracticeCourse">Practice Only (${practicePriceFmt} Kyat)</button>`
                  : ''
              }
               <button type="button" class="btn btn-primary" id="btnUnlockFullCourse">Unlock Full Course (${escapeHTML(fullPriceFmt)} Kyat)</button>`
        }
      </div>
    `;

    const unlockBtn = document.getElementById('btnUnlockFullCourse');
    if (unlockBtn) {
      unlockBtn.onclick = () => {
        const reqPlan = pendingCourseReq?.planType === 'practice_course' ? 'practice_course' : 'course';
        if (window.LinguaAuthUI && typeof window.LinguaAuthUI.openSubscribeCourseModal === 'function') {
          window.LinguaAuthUI.openSubscribeCourseModal(info.courseName, reqPlan);
        } else if (window.LinguaAuthUI && typeof window.LinguaAuthUI.openSubscribeModal === 'function') {
          window.LinguaAuthUI.openSubscribeModal({ mode: 'course', courseName: info.courseName, planType: reqPlan });
        }
      };
    }

    const practiceBtn = document.getElementById('btnUnlockPracticeCourse');
    if (practiceBtn) {
      practiceBtn.onclick = () => {
        if (window.LinguaAuthUI && typeof window.LinguaAuthUI.openSubscribeCourseModal === 'function') {
          window.LinguaAuthUI.openSubscribeCourseModal(info.courseName, 'practice_course');
        } else if (window.LinguaAuthUI && typeof window.LinguaAuthUI.openSubscribeModal === 'function') {
          window.LinguaAuthUI.openSubscribeModal({ mode: 'course', courseName: info.courseName, planType: 'practice_course' });
        }
      };
    }

    renderActiveCourseIntroVideo(info);
  }

  function pauseCourseIntroVideo() {
    const card = document.getElementById('activeCourseIntroVideo');
    if (!card) return;
    card.querySelectorAll('video').forEach((v) => {
      if (v && !v.paused && typeof v.pause === 'function') {
        try { v.pause(); } catch (_) {}
      }
    });
    card.querySelectorAll('iframe[data-embed-src]').forEach((ifr) => {
      const baseSrc = String(ifr.getAttribute('data-embed-src') || '').trim();
      if (baseSrc && ifr.getAttribute('src') && ifr.getAttribute('src') !== baseSrc) {
        ifr.setAttribute('src', baseSrc);
      } else if (baseSrc && ifr.getAttribute('src')) {
        // Reload iframe to stop playing audio/video when leaving course view
        ifr.setAttribute('src', baseSrc);
      }
    });
  }

  function renderActiveCourseIntroVideo(info) {
    const header = document.getElementById('activeCourseHeader');
    if (!header) return;

    let card = document.getElementById('activeCourseIntroVideo');
    if (!card) {
      card = document.createElement('div');
      card.id = 'activeCourseIntroVideo';
      card.className = 'course-intro-video-card';
      header.insertAdjacentElement('afterend', card);
    }

    const rawUrl = String(info?.introVideoUrl || '').trim();
    const courseLabel = String(info?.courseName || activeCourseName || 'Course').trim();
    const renderKey = `${courseKeySlug(courseLabel)}::${rawUrl}`;

    if (!rawUrl) {
      pauseCourseIntroVideo();
      card.dataset.introRenderKey = '';
      card.innerHTML = '';
      card.hidden = true;
      return;
    }

    if (card.dataset.introRenderKey === renderKey && !card.hidden) {
      return;
    }

    card.dataset.introRenderKey = renderKey;
    card.hidden = false;

    const parsed = parseLessonVideoSource(rawUrl);
    const isEmbed = Boolean(parsed.isEmbed && parsed.embedUrl);
    const streamSrc = isEmbed
      ? parsed.embedUrl
      : parsed.isExternal && parsed.streamUrl
      ? parsed.streamUrl
      : backendAssetUrl(rawUrl);
    const fallbackRaw = !isEmbed && parsed.isExternal && parsed.streamUrl ? parsed.streamUrl : rawUrl;
    const videoTitle = `${courseLabel} — Course Intro Video`;

    const mediaStageHtml = isEmbed
      ? `<iframe
          id="courseIntroVideoEmbed"
          class="course-intro-video-embed"
          src="${escapeHTML(parsed.embedUrl)}"
          data-embed-src="${escapeHTML(parsed.embedUrl)}"
          data-fs-title="${escapeHTML(videoTitle)}"
          title="${escapeHTML(videoTitle)}"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen"
          allowfullscreen
          loading="lazy"
          referrerpolicy="strict-origin-when-cross-origin"
        ></iframe>`
      : `<video
          id="courseIntroVideoPlayer"
          class="course-intro-video-player"
          src="${escapeHTML(streamSrc)}"
          data-lp-media-raw="${escapeHTML(fallbackRaw)}"
          controls
          playsinline
          preload="metadata"
        >
          Your browser does not support the video tag.
        </video>
        <div class="lp-video-loading-overlay" aria-hidden="true">
          <div class="lp-video-spinner" role="progressbar" aria-label="Loading intro video"></div>
          <span class="lp-video-loading-pill">Loading intro video…</span>
        </div>`;

    card.innerHTML = `
      <div class="course-intro-video-head">
        <div class="course-intro-video-meta">
          <span class="course-intro-video-kicker">Course Introduction</span>
          <h3 class="course-intro-video-title">${escapeHTML(courseLabel)} Intro Video</h3>
        </div>
        <div class="course-intro-video-actions">
          <button
            type="button"
            class="btn-video-control"
            data-lp-video-fs
            data-lp-video-target="${isEmbed ? '#courseIntroVideoEmbed' : '#courseIntroVideoPlayer'}"
            data-lp-video-title="${escapeHTML(videoTitle)}"
            aria-label="View Course Intro Video Fullscreen"
          >⛶ Fullscreen</button>
        </div>
      </div>
      <div class="course-intro-video-stage">
        ${mediaStageHtml}
      </div>
      <div id="courseIntroVideoStatus" class="course-intro-video-status" hidden></div>
    `;

    if (!isEmbed) {
      const videoEl = card.querySelector('#courseIntroVideoPlayer');
      const stageWrap = card.querySelector('.course-intro-video-stage');
      const statusEl = card.querySelector('#courseIntroVideoStatus');
      if (videoEl && stageWrap) {
        attachVideoBufferingUi(videoEl, stageWrap);
        videoEl.addEventListener('error', () => {
          if (window.LinguaBackend && typeof window.LinguaBackend.tryNextMediaFallback === 'function') {
            if (window.LinguaBackend.tryNextMediaFallback(videoEl, fallbackRaw)) {
              return;
            }
          }
          if (statusEl) {
            statusEl.hidden = false;
            statusEl.textContent = 'Intro video could not be loaded. Please check the video file or link.';
          }
        });
        videoEl.addEventListener('loadeddata', () => {
          if (statusEl) {
            statusEl.hidden = true;
            statusEl.textContent = '';
          }
        });
      }
    }
  }

  function switchCourse(courseName, updateUrl = true) {
    pauseCourseIntroVideo();
    activeCourseName = normalizeCourseName(courseName);
    renderCourseSidebar();
    renderLessonGrid();
    closeLessonWorkspace(false);

    if (updateUrl) {
      const url = new URL(window.location);
      if (activeSubjectId) {
        url.searchParams.set('subject', activeSubjectId);
      }
      url.searchParams.set('course', activeCourseName);
      url.searchParams.delete('category');
      url.searchParams.delete('lesson');
      window.history.pushState({}, '', url);
    }
  }

  // --- Render Upload & Pricing Action Bar ---
  function renderCurriculumManageBar() {
    const section = document.getElementById('curriculumListSection');
    const grid = document.getElementById('lessonsGrid');
    if (!section || !grid) return;

    let bar = document.getElementById('curriculumAccessManageBar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'curriculumAccessManageBar';
      bar.className = 'curriculum-manage-bar';
      grid.parentNode.insertBefore(bar, grid);
    }

    const authState = window.LinguaAuth ? window.LinguaAuth.getState() : { user: null, isAdmin: false, profile: null };
    const courseInfo = getCoursePricingInfo(activeCourseName);
    const coursePracFmt = Number(courseInfo.practicePrice || 55000).toLocaleString('en-US');
    const hasCourseExercises = Boolean(courseInfo.hasExercises);

    let accessSummary = hasCourseExercises
      ? `Free starter lessons open · Choose Full Access or ${coursePracFmt} Kyat Practice-Only (No Video)`
      : 'Free starter lessons open · Unlock Individual Lessons or Full Course (with Video)';
    if (authState.isAdmin) {
      accessSummary = 'Admin signed in · Manage courses, pricing & Excel curriculum';
    } else if (courseInfo.unlocked) {
      accessSummary = `${courseInfo.courseName} Course Pass Active · All Lessons Unlocked`;
    } else if (courseInfo.isPracticeOnly) {
      accessSummary = `${courseInfo.courseName} Practice-Only Active · Exercises, Writing & Pronunciation (No Video)`;
    } else if (authState.user) {
      accessSummary = hasCourseExercises
        ? `Choose Full Access (with Video) or Practice-Only (${coursePracFmt} Kyat · No Video)`
        : 'Choose Individual Lesson Pass or Full Course Access (with Video)';
    }

    bar.innerHTML = `
      <span class="curriculum-access-summary">${escapeHTML(accessSummary)}</span>
      <div class="curriculum-manage-actions">
        ${
          !courseInfo.unlocked && !authState.isAdmin
            ? `<button type="button" class="btn-manage-inline btn-manage-upgrade" id="btnGridViewPlans">${courseInfo.isPracticeOnly ? 'Upgrade for Video' : 'Unlock Lesson / Course'}</button>`
            : ''
        }
        ${
          authState.isAdmin
            ? `<button type="button" class="btn-manage-inline" id="btnGridManagePricing">Upload &amp; Set Free/Paid</button>`
            : ''
        }
      </div>
    `;

    const viewPlansBtn = document.getElementById('btnGridViewPlans');
    if (viewPlansBtn) {
      viewPlansBtn.onclick = () => {
        if (window.LinguaAuthUI && typeof window.LinguaAuthUI.openSubscribeCourseModal === 'function') {
          window.LinguaAuthUI.openSubscribeCourseModal(activeCourseName);
        } else if (window.LinguaAuthUI) {
          window.LinguaAuthUI.openSubscribeModal();
        }
      };
    }

    const manageBtn = document.getElementById('btnGridManagePricing');
    if (manageBtn) {
      manageBtn.onclick = () => openExcelManagerModal();
    }

    renderCurriculumMembershipNotice(bar, authState);
    renderKyatUnlockContinuityBanner(bar, authState);
  }

  function renderKyatUnlockContinuityBanner(manageBar, authState) {
    if (!manageBar || !manageBar.parentNode) return;
    let banner = document.getElementById('curriculumKyatContinuityBanner');

    if (authState?.isAdmin) {
      if (banner) banner.hidden = true;
      return;
    }

    const pendingList = Array.isArray(authState?.myRequests)
      ? authState.myRequests.filter((r) => String(r?.status || '').toLowerCase() === 'pending')
      : [];
    const activePending =
      getPendingKyatRequestForTarget({ courseName: activeCourseName }) || pendingList[0] || null;

    const draft =
      window.LinguaAuthUI && typeof window.LinguaAuthUI.getKyatUnlockDraft === 'function'
        ? window.LinguaAuthUI.getKyatUnlockDraft()
        : null;
    const draftAlreadyUnlocked =
      Boolean(draft && authState?.user) &&
      window.LinguaAuthUI &&
      typeof window.LinguaAuthUI.isTargetAlreadyUnlocked === 'function' &&
      window.LinguaAuthUI.isTargetAlreadyUnlocked(authState, draft);

    if (draftAlreadyUnlocked && window.LinguaAuthUI && typeof window.LinguaAuthUI.clearKyatUnlockDraft === 'function') {
      window.LinguaAuthUI.clearKyatUnlockDraft({ silent: true });
    }

    const showPending = Boolean(authState?.user && activePending);
    const showDraft = Boolean(!showPending && draft && !draftAlreadyUnlocked);

    if (!showPending && !showDraft) {
      if (banner) banner.hidden = true;
      return;
    }

    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'curriculumKyatContinuityBanner';
      manageBar.parentNode.insertBefore(banner, manageBar);
    }

    banner.hidden = false;
    banner.setAttribute('role', 'status');

    if (showPending) {
      const targetLabel = String(activePending.lessonTitle || activePending.courseName || 'Lesson Pass');
      const amtLabel = String(activePending.amountLabel || '').trim();
      const syncHint = activePending._pendingServerSync
        ? 'Saved locally on this device — retry cloud sync or share your Request Code via Telegram/Email.'
        : activePending.deliveredVia === 'firestore'
        ? 'Sent to Admin via Cloud Queue · Waiting for QR payment verification.'
        : 'Synced to Admin · Waiting for QR payment verification.';

      banner.className = 'lp-kyat-continuity-banner is-pending';
      banner.innerHTML = `
        <div class="lp-kyat-continuity-copy">
          <strong>⏳ Pending Kyat QR Verification · ${escapeHTML(targetLabel)}${amtLabel ? ` (${escapeHTML(amtLabel)})` : ''}</strong>
          <span>${escapeHTML(syncHint)}</span>
        </div>
        <div class="lp-kyat-continuity-actions">
          <button type="button" class="btn btn-primary btn-sm" id="btnKyatCheckStatus">Check Approval Status</button>
          <button type="button" class="btn btn-secondary btn-sm" id="btnKyatViewInstructions">View QR &amp; Code</button>
        </div>
      `;

      const checkBtn = banner.querySelector('#btnKyatCheckStatus');
      if (checkBtn) {
        checkBtn.onclick = async () => {
          checkBtn.disabled = true;
          const orig = checkBtn.textContent;
          checkBtn.textContent = 'Checking…';
          try {
            if (window.LinguaAuthUI && typeof window.LinguaAuthUI.syncPendingUnlockStatus === 'function') {
              const out = await window.LinguaAuthUI.syncPendingUnlockStatus({ force: true });
              if (!out?.unlockedChanged && window.LinguaAuthUI?.showToast) {
                window.LinguaAuthUI.showToast('Checked status — still awaiting admin verification.', 'info');
              }
            } else if (window.LinguaAuth && typeof window.LinguaAuth.refreshStudentAccessAndRequests === 'function') {
              await window.LinguaAuth.refreshStudentAccessAndRequests({ force: true });
            }
            renderLessonGrid();
          } finally {
            if (checkBtn && document.body.contains(checkBtn)) {
              checkBtn.disabled = false;
              checkBtn.textContent = orig;
            }
          }
        };
      }

      const viewBtn = banner.querySelector('#btnKyatViewInstructions');
      if (viewBtn) {
        viewBtn.onclick = () => {
          if (!window.LinguaAuthUI || typeof window.LinguaAuthUI.openSubscribeModal !== 'function') return;
          if (activePending.lessonId) {
            window.LinguaAuthUI.openSubscribeModal({
              id: activePending.lessonId,
              title: activePending.lessonTitle,
              course: activePending.courseName || activeCourseName,
              planType: activePending.planType
            });
          } else {
            window.LinguaAuthUI.openSubscribeModal({
              mode: 'course',
              courseName: activePending.courseName || activeCourseName,
              planType: activePending.planType === 'practice_course' ? 'practice_course' : 'course'
            });
          }
        };
      }
      return;
    }

    // Draft recovery state
    const draftTitle = String(draft.lessonTitle || `${draft.courseName || activeCourseName} Course`);
    const draftAmt = String(draft.amountLabel || '').trim();
    banner.className = 'lp-kyat-continuity-banner is-draft';
    banner.innerHTML = `
      <div class="lp-kyat-continuity-copy">
        <strong>💳 Unfinished Kyat Unlock Request · ${escapeHTML(draftTitle)}${draftAmt ? ` (${escapeHTML(draftAmt)})` : ''}</strong>
        <span>${
          authState?.user
            ? 'Your selected plan and entered contact details were restored after refresh. Resume to submit your QR payment request.'
            : 'Your selected Kyat unlock plan was saved. Sign in and resume right where you left off.'
        }</span>
      </div>
      <div class="lp-kyat-continuity-actions">
        <button type="button" class="btn btn-primary btn-sm" id="btnKyatResumeDraft">Resume Unlock →</button>
        <button type="button" class="btn btn-secondary btn-sm" id="btnKyatDismissDraft">Dismiss</button>
      </div>
    `;

    const resumeBtn = banner.querySelector('#btnKyatResumeDraft');
    if (resumeBtn) {
      resumeBtn.onclick = () => {
        if (window.LinguaAuthUI && typeof window.LinguaAuthUI.resumeKyatUnlockDraft === 'function') {
          window.LinguaAuthUI.resumeKyatUnlockDraft();
        }
      };
    }

    const dismissBtn = banner.querySelector('#btnKyatDismissDraft');
    if (dismissBtn) {
      dismissBtn.onclick = () => {
        if (window.LinguaAuthUI && typeof window.LinguaAuthUI.clearKyatUnlockDraft === 'function') {
          window.LinguaAuthUI.clearKyatUnlockDraft();
        }
        banner.hidden = true;
      };
    }
  }

  function renderCurriculumMembershipNotice(manageBar, authState) {
    if (!manageBar || !manageBar.parentNode) return;
    let notice = document.getElementById('curriculumMembershipNotice');
    const profile = authState?.profile;
    if (!authState?.user || !profile || authState.isAdmin) {
      if (notice) notice.hidden = true;
      return;
    }
    const api = window.LinguaAuth;
    const life =
      api && typeof api.evaluateMembershipLifecycle === 'function'
        ? api.evaluateMembershipLifecycle(profile.membershipStatus, profile.membershipExpiresAt)
        : {
            status: String(profile.membershipStatus || 'free').replace('expired', 'inactive'),
            daysRemaining: null
          };
    if (life.status !== 'grace_period' && life.status !== 'inactive') {
      if (notice) notice.hidden = true;
      return;
    }

    if (!notice) {
      notice = document.createElement('div');
      notice.id = 'curriculumMembershipNotice';
      manageBar.parentNode.insertBefore(notice, manageBar);
    }

    notice.hidden = false;
    if (life.status === 'grace_period') {
      const daysLabel =
        typeof life.daysRemaining === 'number'
          ? life.daysRemaining === 0
            ? 'expires today'
            : `${life.daysRemaining} day${life.daysRemaining === 1 ? '' : 's'} remaining`
          : 'ending soon';
      notice.className = 'curriculum-grace-notice';
      notice.setAttribute('role', 'alert');
      notice.innerHTML = `
        <div class="curriculum-grace-copy">
          <strong>Grace Period · Membership ${escapeHTML(daysLabel)}</strong>
          <span>Your unlocked courses and lessons remain accessible during your grace period${
            profile.membershipExpiresAt ? ` (expires ${escapeHTML(profile.membershipExpiresAt)})` : ''
          }. Renew soon to keep uninterrupted access.</span>
        </div>
        <button type="button" class="btn btn-primary btn-sm" id="btnCurriculumRenewGrace">Renew Membership</button>
      `;
    } else {
      notice.className = 'curriculum-expired-notice';
      notice.setAttribute('role', 'alert');
      notice.innerHTML = `
        <div class="curriculum-grace-copy">
          <strong>Membership Inactive (Expired)</strong>
          <span>Your membership${
            profile.membershipExpiresAt ? ` expired on ${escapeHTML(profile.membershipExpiresAt)}` : ' has expired'
          }. Free starter lessons remain open; renew a pass to unlock paid courses and lessons.</span>
        </div>
        <button type="button" class="btn btn-primary btn-sm" id="btnCurriculumRenewGrace">Renew Pass</button>
      `;
    }

    const renewBtn = document.getElementById('btnCurriculumRenewGrace');
    if (renewBtn) {
      renewBtn.onclick = () => {
        if (window.LinguaAuthUI && typeof window.LinguaAuthUI.openSubscribeCourseModal === 'function') {
          window.LinguaAuthUI.openSubscribeCourseModal(activeCourseName);
        } else if (window.LinguaAuthUI && typeof window.LinguaAuthUI.openSubscribeModal === 'function') {
          window.LinguaAuthUI.openSubscribeModal();
        }
      };
    }
  }

  // --- Render Lesson Cards Grid ---
  function renderLessonGrid() {
    const grid = document.getElementById('lessonsGrid');
    if (!grid) return;

    const visibleCourses = computeCoursesList();
    if (!visibleCourses.length || !activeCourseName) {
      const header = document.getElementById('activeCourseHeader');
      if (header) header.innerHTML = '';
      pauseCourseIntroVideo();
      const introCard = document.getElementById('activeCourseIntroVideo');
      if (introCard) {
        introCard.innerHTML = '';
        introCard.hidden = true;
      }
      const manageBar = document.getElementById('curriculumAccessManageBar');
      if (manageBar) manageBar.innerHTML = '';
      const meta = getActiveSubjectMeta();
      const subjName = String(meta?.name || 'this subject').trim() || 'this subject';
      grid.innerHTML = `
        <div class="course-empty-box">
          <h3>No courses available under ${escapeHTML(subjName)} yet</h3>
          <p>Courses and lessons for ${escapeHTML(subjName)} will appear here once published by your instructor.</p>
          <div style="margin-top: 16px;">
            <a href="subjects.html" class="btn btn-secondary">← Choose Another Subject</a>
          </div>
        </div>
      `;
      return;
    }

    const targetSlug = courseKeySlug(activeCourseName);
    const filtered = getVisibleLessonsList().filter((l) => courseKeySlug(getLessonCourse(l)) === targetSlug);

    renderActiveCourseHeader(filtered.length);
    renderCurriculumManageBar();

    if (!filtered.length) {
      if (!lessonsHydrated) {
        grid.innerHTML = `
          <div class="course-empty-box">
            <h3>Loading ${escapeHTML(activeCourseName)} lessons…</h3>
            <p>Fetching the latest published lessons for ${escapeHTML(activeCourseName)}.</p>
          </div>
        `;
        return;
      }
      grid.innerHTML = `
        <div class="course-empty-box">
          <h3>No published lessons under ${escapeHTML(activeCourseName)} yet</h3>
          <p>Published lessons for ${escapeHTML(activeCourseName)} will appear here once enabled by your instructor.</p>
        </div>
      `;
      return;
    }

    grid.innerHTML = filtered.map((lesson, idx) => {
      const lessonId = lesson.id || `lesson-${idx + 1}`;
      const title = lesson.title || `Lesson ${idx + 1}`;
      const cnTitle = lesson.chineseTitle || '';
      const pinyin = lesson.pinyin || '';
      const meaning = lesson.meaning || '';
      const desc = lesson.description || '';
      const courseName = getLessonCourse(lesson);
      const level = lesson.level || courseName;
      const rawPoster = String(lesson.posterUrl || lesson.poster || 'assets/images/hsk02-ppt-01-cover-mx3ni0xj-lo14.jpg');
      const poster = backendAssetUrl(rawPoster);
      const pricing = resolveLessonPricing(lesson);
      const isPaid = pricing.accessType === 'paid';
      const accessTier = getLessonAccessTier(lesson);
      const isUnlocked = accessTier !== 'none';
      const isPracticeOnly = accessTier === 'practice';
      const isLocked = isPaid && !isUnlocked;
      const pendingReq = isLocked ? getPendingKyatRequestForTarget({ lessonId, courseName }) : null;

      const formattedPrice = Number(pricing.price ?? 0).toLocaleString('en-US');
      const formattedPracticePrice = Number(pricing.practicePrice ?? 0).toLocaleString('en-US');
      const lessonHasEx = Boolean(pricing.hasExercises);
      const accessMetaText = !isPaid
        ? 'Free Lesson'
        : accessTier === 'full'
        ? `Unlocked · ${formattedPrice} Kyat`
        : isPracticeOnly
        ? 'Practice Only (No Video)'
        : pendingReq
        ? '⏳ Pending Verification'
        : `${formattedPrice} Kyat`;
      const accessTagClass = !isPaid
        ? 'is-free'
        : isPracticeOnly
        ? 'is-practice'
        : isUnlocked
        ? 'is-unlocked'
        : pendingReq
        ? 'is-pending'
        : 'is-paid';
      const lessonPdfCount = getLessonPdfList(lesson).length + getLinkedSlidePdfDecksForLesson(lesson).length;
      const pdfSuffix =
        lessonPdfCount > 1
          ? ` · 📄 ${lessonPdfCount} PDFs`
          : lessonPdfCount === 1
          ? ' · 📄 PDF Workbook'
          : '';
      const featuresLine = isPracticeOnly
        ? `🎧 Listening · 📖 Reading · 🖌️ Writing · 🎤 Speaking (Video Excluded)${pdfSuffix}`
        : lessonHasEx
        ? isLocked
          ? `📺 Video · Practice Only (${formattedPracticePrice} Kyat) · 🎧 Listening · 📖 Reading · 🖌️ Writing · 🎤 Speaking${pdfSuffix}`
          : `📺 Video · 🎧 Listening · 📖 Reading · 🖌️ Writing · 🎤 Speaking${pdfSuffix}`
        : `📺 Video · 🎧 Listening · 📖 Reading · 🖌️ Writing · 🎤 Speaking${pdfSuffix}`;
      const isLessonDone = isCurriculumLessonCompleted(lessonId);
      const cardTabState = computeLessonTabProgressState(lesson);
      const cardProgPct = isLessonDone ? 100 : cardTabState.progressPct;
      const lessonXp = getLessonXpValue(lesson);
      const earnedXp = lessonXp > 0 && cardProgPct > 0 ? Math.round((lessonXp * cardProgPct) / 100) : 0;
      const launchInfo = getLessonLaunchInfo(lesson);
      const btnText = isLocked
        ? pendingReq
          ? `⏳ Pending Verification (${escapeHTML(pendingReq.amountLabel || `${formattedPrice} Kyat`)}) →`
          : `🔒 Unlock (${escapeHTML(formattedPrice)} Kyat) →`
        : launchInfo.mode === 'restart'
        ? '🔄 Restart Lesson →'
        : launchInfo.mode === 'continue'
        ? '⚡ Continue Lesson →'
        : isPracticeOnly
        ? '✏️ Start Practice (4 Pages) →'
        : '🚀 Start Lesson →';
      const btnClass = isLocked
        ? pendingReq
          ? 'lesson-button-pending'
          : 'lesson-button-locked'
        : launchInfo.mode === 'restart'
        ? 'btn-secondary lesson-button-restart'
        : launchInfo.mode === 'continue'
        ? 'btn-primary lesson-button-continue'
        : 'btn-primary';
      const cardFurthestLabel = isLessonDone
        ? 'Completed'
        : cardTabState.lastCompletedTab
        ? `Done: ${WORKSPACE_TAB_LABELS[cardTabState.lastCompletedTab] || cardTabState.lastCompletedTab}`
        : cardTabState.highestUnlockedTab && cardTabState.highestUnlockedTab !== cardTabState.orderedTabs[0]
        ? `At: ${WORKSPACE_TAB_LABELS[cardTabState.highestUnlockedTab] || cardTabState.highestUnlockedTab}`
        : '';

      return `
        <article class="lesson-card ${isLocked ? 'lesson-card-locked' : ''} ${pendingReq ? 'lesson-card-pending' : ''}" id="card-${escapeHTML(lessonId)}">
          <div class="lesson-card-image">
            <img src="${escapeHTML(poster)}" data-raw-src="${escapeHTML(rawPoster)}" alt="${escapeHTML(title)}" onerror="if(window.LinguaBackend&&window.LinguaBackend.handleImgErrorWithFallback){window.LinguaBackend.handleImgErrorWithFallback(this,'assets/images/hsk02-ppt-01-cover-mx3ni0xj-lo14.jpg',this.dataset.rawSrc);}else{this.onerror=null; this.src='assets/images/hsk02-ppt-01-cover-mx3ni0xj-lo14.jpg';}" loading="lazy" decoding="async">
          </div>
          <div class="lesson-card-content">
            <div class="lesson-meta-line">
              <span class="lesson-category-tag">${escapeHTML(courseName)}</span>
              ${isLessonDone ? '<span class="lesson-access-tag is-free">✓ Completed</span>' : ''}
              <span class="lesson-access-tag ${accessTagClass}">${escapeHTML(accessMetaText)}</span>
            </div>
            <span class="lesson-level">${escapeHTML(level)}${lessonXp > 0 && !(cardProgPct > 0 || isLessonDone) ? ` · <span class="lesson-xp-inline">${lessonXp.toLocaleString()} XP</span>` : ''}</span>
            <h3>${escapeHTML(title)}</h3>
            ${cnTitle ? `<div class="lesson-chinese-title chinese-kaiti" style="font-family: 'KaiTi', 'STKaiti', '楷体', 'Kaiti SC', 'Ma Shan Zheng', serif;">${escapeHTML(cnTitle)}</div>` : ''}
            ${pinyin ? `<div class="lesson-pinyin">${escapeHTML(pinyin)}</div>` : ''}
            ${meaning ? `<div class="lesson-meaning">${escapeHTML(meaning)}</div>` : ''}
            <p class="lesson-description">${escapeHTML(desc)}</p>

            ${
              cardProgPct > 0 || isLessonDone
                ? `<div class="lesson-card-progress-wrap" aria-label="Lesson progress ${cardProgPct}%${lessonXp > 0 ? `, ${earnedXp} of ${lessonXp} XP` : ''}">
                     <div class="lesson-card-progress-meta">
                       <span>${cardFurthestLabel ? escapeHTML(cardFurthestLabel) : 'In Progress'}</span>
                       <span class="lesson-card-progress-stats">${cardProgPct}%${lessonXp > 0 ? ` · ${earnedXp.toLocaleString()} / ${lessonXp.toLocaleString()} XP` : ''}</span>
                     </div>
                     <div class="lesson-card-progress-bar">
                       <div class="lesson-card-progress-fill ${isLessonDone ? 'is-complete' : ''}" style="width: ${cardProgPct}%;"></div>
                     </div>
                   </div>`
                : ''
            }

            <div class="lesson-features-line">${escapeHTML(featuresLine)}</div>

            <div class="lesson-card-actions" style="margin-top: auto;">
              <button type="button" class="btn ${btnClass} lesson-button" style="width: 100%; text-align: center;" data-lesson-id="${escapeHTML(lessonId)}" data-launch-mode="${escapeHTML(launchInfo.mode)}">
                ${btnText}
              </button>
            </div>
          </div>
        </article>
      `;
    }).join('');

    grid.querySelectorAll('.lesson-button').forEach(btn => {
      btn.onclick = () => {
        const lessonId = btn.dataset.lessonId;
        const mode = btn.dataset.launchMode || '';
        handleStartLessonClick(lessonId, mode);
      };
    });
  }

  let pendingDeepLinkLessonId = null;
  let lessonPdfModalBound = false;

  function getLessonPdfFilename(lesson, rawPdf, preferredFilename) {
    const cleanPref = String(preferredFilename || '').trim();
    if (cleanPref) {
      return /\.pdf$/i.test(cleanPref) ? cleanPref : `${cleanPref}.pdf`;
    }
    const cleanRaw = String(rawPdf || '').trim();
    let candidate = '';
    if (cleanRaw && !/^data:/i.test(cleanRaw)) {
      const noQuery = cleanRaw.split('#')[0].split('?')[0];
      const parts = noQuery.split('/');
      let last = parts[parts.length - 1] || '';
      try {
        last = decodeURIComponent(last);
      } catch (_) {}
      if (last) {
        candidate = last.replace(/-[a-z0-9]{6,10}-[a-z0-9]{4}(?=\.pdf$)/i, '');
      }
    }
    if (!candidate) {
      const baseSlug =
        String((lesson && (lesson.title || lesson.id)) || 'lesson-workbook')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '') || 'lesson-workbook';
      candidate = `${baseSlug}.pdf`;
    }
    if (!/\.pdf$/i.test(candidate)) {
      candidate += '.pdf';
    }
    return candidate;
  }

  function getLessonPdfList(lesson) {
    if (!lesson || typeof lesson !== 'object') return [];
    let items = [];
    if (window.LinguaBackend && typeof window.LinguaBackend.parseLessonPdfItems === 'function') {
      items = window.LinguaBackend.parseLessonPdfItems(
        lesson,
        lesson.pdfUrl || lesson.pdf_url || lesson.PdfUrl || lesson.pdf || '',
        lesson.title || lesson.chineseTitle || lesson.id || 'Lesson PDF',
        lesson.id || ''
      );
    } else {
      const rawJson = String(lesson.pdfsJson || lesson.pdfs_json || '').trim();
      if (rawJson) {
        try {
          const parsed = JSON.parse(rawJson);
          if (Array.isArray(parsed)) {
            items = parsed
              .filter((x) => x && typeof x === 'object' && String(x.url || x.pdfUrl || '').trim())
              .map((x, idx) => ({
                order: idx + 1,
                title: String(x.title || '').trim(),
                url: String(x.url || x.pdfUrl || '').trim(),
                filename: String(x.filename || '').trim()
              }));
          }
        } catch (_) {}
      }
      if (!items.length) {
        const single = String(lesson.pdfUrl || lesson.pdf_url || lesson.PdfUrl || lesson.pdf || '').trim();
        if (single) {
          items = [{ order: 1, title: String(lesson.title || 'Lesson Workbook PDF').trim(), url: single, filename: '' }];
        }
      }
    }
    return items.map((item, idx) => {
      const fileName = getLessonPdfFilename(lesson, item.url, item.filename);
      const displayTitle =
        String(item.title || '').trim() ||
        fileName.replace(/\.pdf$/i, '') ||
        `Lesson PDF ${idx + 1}`;
      return {
        order: Number(item.order) || idx + 1,
        title: displayTitle,
        url: String(item.url || '').trim(),
        filename: fileName
      };
    });
  }

  function getLessonPdfUrl(lesson) {
    const list = getLessonPdfList(lesson);
    return list.length ? list[0].url : '';
  }

  function getLessonPdfCandidateUrls(rawPdf) {
    const clean = String(rawPdf || '').trim();
    if (!clean) return [];
    if (/^fb-pdf:\/\//i.test(clean)) return [];
    if (/^data:/i.test(clean)) return [clean];
    const list = [];
    const seen = new Set();
    const push = (u) => {
      const s = String(u || '').trim();
      if (!s || seen.has(s)) return;
      seen.add(s);
      list.push(s);
    };
    if (window.LinguaBackend && typeof window.LinguaBackend.buildMediaFallbackChain === 'function') {
      const chain = window.LinguaBackend.buildMediaFallbackChain(clean);
      if (Array.isArray(chain)) {
        chain.forEach(push);
      }
    }
    push(backendAssetUrl(clean));
    if (!/^https?:\/\//i.test(clean)) {
      push(clean.replace(/^\/+/, ''));
    }
    return list;
  }

  function triggerPdfAnchorDownload(href, fileName, openInNewTab) {
    const a = document.createElement('a');
    a.href = href;
    if (!openInNewTab && fileName) {
      a.download = fileName;
    }
    if (openInNewTab) {
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
    }
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      try {
        document.body.removeChild(a);
      } catch (_) {}
    }, 250);
  }

  async function downloadSinglePdfItem(pdfItem, lesson, onStatus) {
    const rawPdf = String(pdfItem && pdfItem.url ? pdfItem.url : '').trim();
    if (!rawPdf) {
      if (onStatus) onStatus('No PDF file link found.', 'error');
      return false;
    }
    const fileName = getLessonPdfFilename(lesson, rawPdf, pdfItem && pdfItem.filename);
    if (/^data:/i.test(rawPdf)) {
      triggerPdfAnchorDownload(rawPdf, fileName, false);
      if (onStatus) onStatus(`Download started (${fileName}).`, 'success');
      return true;
    }

    if (/^fb-pdf:\/\//i.test(rawPdf)) {
      if (!window.LinguaAuth || typeof window.LinguaAuth.fetchPdfAssetFromFirestore !== 'function') {
        if (onStatus) onStatus('Cloud PDF downloader is still loading. Please try again in a moment.', 'error');
        return false;
      }
      if (onStatus) onStatus(`Downloading ${fileName}…`, 'info');
      try {
        const asset = await window.LinguaAuth.fetchPdfAssetFromFirestore(rawPdf, {
          onProgress: (pct) => {
            if (onStatus && pct < 100) onStatus(`Downloading ${fileName} (${pct}%)…`, 'info');
          }
        });
        if (!asset || !asset.blob || !asset.blob.size) {
          if (onStatus) onStatus(`Could not load ${fileName} from cloud. Please try again.`, 'error');
          return false;
        }
        const dlName = (pdfItem && pdfItem.filename) || asset.filename || fileName;
        const objectUrl = URL.createObjectURL(asset.blob);
        triggerPdfAnchorDownload(objectUrl, dlName, false);
        setTimeout(() => {
          try {
            URL.revokeObjectURL(objectUrl);
          } catch (_) {}
        }, 60000);
        if (onStatus) onStatus(`Download started (${dlName}).`, 'success');
        return true;
      } catch (_) {
        if (onStatus) onStatus(`Failed to download ${fileName}. Please check your connection.`, 'error');
        return false;
      }
    }

    const candidates = getLessonPdfCandidateUrls(rawPdf);
    if (!candidates.length) {
      if (onStatus) onStatus(`Could not resolve PDF link for ${fileName}.`, 'error');
      return false;
    }

    if (onStatus) onStatus(`Preparing ${fileName}…`, 'info');

    for (let i = 0; i < candidates.length; i++) {
      const candidateUrl = candidates[i];
      try {
        const res = await fetch(candidateUrl, { cache: 'no-store' });
        if (!res.ok) continue;
        const ct = String(res.headers.get('content-type') || '').toLowerCase();
        if (ct.includes('text/html')) continue;
        const blob = await res.blob();
        if (!blob || blob.size === 0) continue;
        const pdfBlob =
          blob.type && blob.type.toLowerCase().includes('pdf')
            ? blob
            : new Blob([blob], { type: 'application/pdf' });
        const objectUrl = URL.createObjectURL(pdfBlob);
        triggerPdfAnchorDownload(objectUrl, fileName, false);
        setTimeout(() => {
          try {
            URL.revokeObjectURL(objectUrl);
          } catch (_) {}
        }, 60000);
        if (onStatus) onStatus(`Download started (${fileName}).`, 'success');
        return true;
      } catch (_) {
        // Try next failover source
      }
    }

    // Final fallback when direct fetch is blocked by third-party CORS
    triggerPdfAnchorDownload(candidates[0], fileName, true);
    if (onStatus) onStatus(`Opened ${fileName} for download.`, 'success');
    return true;
  }

  async function downloadAllLessonPdfs(pdfList, lesson, onStatus) {
    const items = Array.isArray(pdfList) ? pdfList : getCombinedLessonDownloadItems(lesson);
    if (!items.length) {
      if (onStatus) onStatus('No PDF files are attached to this lesson.', 'error');
      return false;
    }
    if (items.length === 1) {
      return downloadCombinedLessonItem(items[0], lesson, onStatus);
    }
    let started = 0;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (onStatus) {
        onStatus(`Downloading PDF ${i + 1} / ${items.length}: ${item.title || item.filename}…`, 'info');
      }
      const ok = await downloadCombinedLessonItem(item, lesson, null);
      if (ok) started += 1;
      if (i < items.length - 1) {
        await new Promise((resolve) => setTimeout(resolve, 350));
      }
    }
    if (started === items.length) {
      if (onStatus) onStatus(`Started downloads for all ${items.length} PDFs.`, 'success');
      return true;
    }
    if (started > 0) {
      if (onStatus) onStatus(`Started ${started} of ${items.length} PDF downloads.`, 'success');
      return true;
    }
    if (onStatus) onStatus('Could not download the lesson PDFs.', 'error');
    return false;
  }

  function closeLessonPdfPopup() {
    const backdrop = document.getElementById('lessonPdfModal');
    if (!backdrop) return;
    backdrop.classList.remove('is-open');
    backdrop.setAttribute('aria-hidden', 'true');
  }

  function openLessonPdfPopup(lesson, launchOpts = {}) {
    const backdrop = document.getElementById('lessonPdfModal');
    const card = document.getElementById('lessonPdfModalCard');
    const pdfList = getCombinedLessonDownloadItems(lesson);
    const launchInfo = getLessonLaunchInfo(lesson);
    const mode = launchOpts.mode || launchInfo.mode || 'start';
    const targetTab =
      launchOpts.targetTab ||
      (mode === 'continue'
        ? getOngoingWorkspaceTabForLesson(lesson)
        : getOrderedWorkspaceTabsForLesson(lesson)[0] || 'video');

    const enterWorkspaceFromPopup = () => {
      if (mode === 'restart') {
        restartCurriculumLessonProgress(lesson);
        openLessonWorkspace(lesson.id, true, { tab: targetTab, videoIndex: 0 });
      } else {
        openLessonWorkspace(lesson.id, true, {
          tab: targetTab,
          ...(typeof launchOpts.videoIndex === 'number' ? { videoIndex: launchOpts.videoIndex } : {})
        });
      }
    };

    if (!backdrop || !card || !pdfList.length) {
      enterWorkspaceFromPopup();
      return;
    }

    const courseName = getLessonCourse(lesson);
    const accessTier = getLessonAccessTier(lesson);
    const isMulti = pdfList.length > 1;
    const planLabel =
      accessTier === 'practice'
        ? 'Practice-Only Plan'
        : isMulti
        ? `${pdfList.length} Lesson PDFs`
        : pdfList[0].kind === 'slide'
        ? 'Teaching Slides PDF'
        : 'Lesson Workbook PDF';
    const firstDirectPdf = pdfList.find((x) => x.kind === 'pdf' && x.url);
    const primaryOpenUrl = firstDirectPdf
      ? getLessonPdfCandidateUrls(firstDirectPdf.url)[0] || backendAssetUrl(firstDirectPdf.url)
      : '';
    const continueBtnLabel =
      mode === 'restart'
        ? '🔄 Restart Lesson (0%) →'
        : mode === 'continue'
        ? `⚡ Continue to ${WORKSPACE_TAB_LABELS[targetTab] || 'Lesson'} →`
        : '🚀 Start Lesson →';

    card.innerHTML = `
      <div class="lesson-pdf-modal-header">
        <div>
          <div class="lesson-pdf-modal-meta">
            <span>${escapeHTML(courseName)}</span>
            <span aria-hidden="true">·</span>
            <span>${escapeHTML(planLabel)}</span>
          </div>
          <h2 class="lesson-pdf-modal-title" id="lessonPdfModalTitle">${escapeHTML(lesson.title || lesson.id)}</h2>
          ${
            lesson.chineseTitle || lesson.pinyin
              ? `<div class="lesson-pdf-modal-cn">
                  ${lesson.chineseTitle ? `<span class="chinese-kaiti" style="font-family: 'KaiTi', 'STKaiti', '楷体', 'Kaiti SC', 'Ma Shan Zheng', serif;">${escapeHTML(lesson.chineseTitle)}</span>` : ''}
                  ${lesson.pinyin ? `<span>${escapeHTML(lesson.pinyin)}</span>` : ''}
                </div>`
              : ''
          }
        </div>
        <button type="button" class="lesson-pdf-modal-close" id="btnCloseLessonPdfModal" aria-label="Close PDF popup">&times;</button>
      </div>

      <div class="lesson-pdf-files-list">
        ${pdfList
          .map((pdf, idx) => {
            const isSlideItem = pdf.kind === 'slide';
            const openUrl = !isSlideItem && pdf.url ? getLessonPdfCandidateUrls(pdf.url)[0] || backendAssetUrl(pdf.url) : '';
            return `
              <div class="lesson-pdf-file-row">
                <div class="lesson-pdf-file-icon" aria-hidden="true">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
                    <polyline points="14 2 14 8 20 8"></polyline>
                    <line x1="12" y1="18" x2="12" y2="12"></line>
                    <polyline points="9 15 12 18 15 15"></polyline>
                  </svg>
                </div>
                <div class="lesson-pdf-file-info">
                  <div class="lesson-pdf-file-name" title="${escapeHTML(pdf.title)}">${escapeHTML(pdf.title)}</div>
                  <div class="lesson-pdf-file-sub" title="${escapeHTML(pdf.filename)}">
                    ${escapeHTML(pdf.subtitle || 'PDF Workbook · Ready to download')}
                  </div>
                </div>
                <div class="lesson-pdf-row-actions">
                  <button type="button" class="lesson-pdf-item-dl-btn" data-modal-dl-pdf="${idx}" title="Download ${escapeHTML(pdf.filename)}">
                    Download
                  </button>
                  ${openUrl ? `<a href="${escapeHTML(openUrl)}" target="_blank" rel="noopener noreferrer" class="lesson-pdf-open-link" title="Open in new tab">Open ↗</a>` : ''}
                </div>
              </div>
            `;
          })
          .join('')}
      </div>

      <p class="lesson-pdf-modal-status" id="lessonPdfModalStatus" role="status" aria-live="polite"></p>

      <div class="lesson-pdf-modal-actions">
        <button type="button" class="lesson-pdf-btn-primary" id="btnModalDownloadPdf">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
            <polyline points="7 10 12 15 17 10"></polyline>
            <line x1="12" y1="15" x2="12" y2="3"></line>
          </svg>
          <span>${isMulti ? `Download All PDFs (${pdfList.length})` : 'Download PDF'}</span>
        </button>
        <button type="button" class="lesson-pdf-btn-secondary" id="btnModalContinueLesson">
          ${escapeHTML(continueBtnLabel)}
        </button>
      </div>

      <div class="lesson-pdf-modal-footer">
        <span>You can also download ${isMulti ? 'all of these PDFs' : 'this PDF'} anytime inside the lesson.</span>
        ${!isMulti && primaryOpenUrl ? `<a href="${escapeHTML(primaryOpenUrl)}" target="_blank" rel="noopener noreferrer" class="lesson-pdf-open-link">Open PDF ↗</a>` : ''}
      </div>
    `;

    backdrop.classList.add('is-open');
    backdrop.setAttribute('aria-hidden', 'false');

    const statusEl = document.getElementById('lessonPdfModalStatus');
    const setModalStatus = (msg, kind) => {
      if (!statusEl) return;
      statusEl.textContent = msg;
      statusEl.className = `lesson-pdf-modal-status${kind === 'success' ? ' is-success' : kind === 'error' ? ' is-error' : ''}`;
    };

    const dlAllBtn = document.getElementById('btnModalDownloadPdf');
    const continueBtn = document.getElementById('btnModalContinueLesson');
    const closeBtn = document.getElementById('btnCloseLessonPdfModal');

    if (closeBtn) {
      closeBtn.onclick = () => closeLessonPdfPopup();
    }
    if (continueBtn) {
      continueBtn.onclick = () => {
        closeLessonPdfPopup();
        enterWorkspaceFromPopup();
      };
    }

    card.querySelectorAll('[data-modal-dl-pdf]').forEach((btn) => {
      btn.onclick = async () => {
        const idx = Number(btn.getAttribute('data-modal-dl-pdf'));
        const pdfItem = pdfList[idx];
        if (!pdfItem) return;
        const origText = btn.textContent;
        btn.disabled = true;
        btn.textContent = 'Downloading…';
        try {
          await downloadCombinedLessonItem(pdfItem, lesson, setModalStatus);
        } finally {
          btn.disabled = false;
          btn.textContent = origText;
        }
      };
    });

    if (dlAllBtn) {
      const defaultAllLabel = isMulti ? `Download All PDFs (${pdfList.length})` : 'Download PDF';
      dlAllBtn.onclick = async () => {
        dlAllBtn.disabled = true;
        const labelSpan = dlAllBtn.querySelector('span');
        if (labelSpan) labelSpan.textContent = isMulti ? `Downloading ${pdfList.length} PDFs…` : 'Downloading PDF…';
        try {
          await downloadAllLessonPdfs(pdfList, lesson, setModalStatus);
        } finally {
          dlAllBtn.disabled = false;
          if (labelSpan) labelSpan.textContent = defaultAllLabel;
        }
      };
    }

    if (!lessonPdfModalBound) {
      lessonPdfModalBound = true;
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) closeLessonPdfPopup();
      });
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && backdrop.classList.contains('is-open')) {
          closeLessonPdfPopup();
        }
      });
    }
  }

  function handleStartLessonClick(lessonId, explicitMode = '', extraOpts = {}) {
    const lesson = allLessons.find((l) => isSameLessonId(l.id, lessonId));
    if (!lesson || !isLessonVisibleForStudents(lesson)) return;

    const accessTier = getLessonAccessTier(lesson);
    if (accessTier === 'none') {
      openLessonWorkspace(lesson.id);
      return;
    }

    const launchInfo = getLessonLaunchInfo(lesson);
    const mode = explicitMode || launchInfo.mode || 'start';
    const targetTab =
      mode === 'continue'
        ? getOngoingWorkspaceTabForLesson(lesson)
        : getOrderedWorkspaceTabsForLesson(lesson)[0] || 'video';

    if (getCombinedLessonDownloadItems(lesson).length > 0) {
      openLessonPdfPopup(lesson, {
        mode,
        targetTab,
        ...(typeof extraOpts.videoIndex === 'number' ? { videoIndex: extraOpts.videoIndex } : {})
      });
      return;
    }

    if (mode === 'restart') {
      restartCurriculumLessonProgress(lesson);
      openLessonWorkspace(lesson.id, true, { tab: targetTab, videoIndex: 0 });
      return;
    }

    openLessonWorkspace(lesson.id, true, {
      tab: targetTab,
      ...(typeof extraOpts.videoIndex === 'number' ? { videoIndex: extraOpts.videoIndex } : {})
    });
  }

  function applyWorkspaceVideoTabVisibility(lesson) {
    const allowVideo = getLessonAccessTier(lesson) === 'full';
    const videoTabBtn = document.querySelector('.workspace-tab-btn[data-tab="video"]');
    const videoPanel = document.getElementById('panel-video');
    if (videoTabBtn) {
      videoTabBtn.hidden = !allowVideo;
      videoTabBtn.disabled = !allowVideo;
      videoTabBtn.style.display = allowVideo ? '' : 'none';
      if (!allowVideo) {
        videoTabBtn.classList.remove('active');
        videoTabBtn.setAttribute('aria-selected', 'false');
      }
    }
    if (videoPanel && !allowVideo) {
      pauseWorkspaceVideo();
      videoPanel.innerHTML = '';
      videoPanel.classList.remove('active');
      videoPanel.style.display = 'none';
    } else if (videoPanel) {
      videoPanel.style.display = '';
    }
    return allowVideo;
  }

  function applyWorkspaceBonusTabVisibility(lesson) {
    const bonusGroup = getLessonBonusItems(lesson);
    const hasBonus = bonusGroup.all.length > 0;
    const bonusTabBtn = document.getElementById('workspaceTabBonus') || document.querySelector('.workspace-tab-btn[data-tab="bonus"]');
    const bonusPanel = document.getElementById('panel-bonus');
    if (bonusTabBtn) {
      bonusTabBtn.hidden = !hasBonus;
      bonusTabBtn.disabled = !hasBonus;
      bonusTabBtn.style.display = hasBonus ? '' : 'none';
      if (!hasBonus) {
        bonusTabBtn.classList.remove('active');
        bonusTabBtn.setAttribute('aria-selected', 'false');
      }
    }
    if (bonusPanel) {
      if (!hasBonus) {
        pauseBonusVideos();
        closeBonusImageLightbox();
        bonusPanel.innerHTML = '';
        bonusPanel.classList.remove('active');
        bonusPanel.hidden = true;
        bonusPanel.style.display = 'none';
      } else {
        bonusPanel.hidden = false;
        bonusPanel.style.display = '';
      }
    }
    return hasBonus;
  }

  let bonusVideoObserver = null;

  function disconnectBonusVideoObserver() {
    if (bonusVideoObserver && typeof bonusVideoObserver.disconnect === 'function') {
      try { bonusVideoObserver.disconnect(); } catch (_) {}
    }
    bonusVideoObserver = null;
  }

  function stopVideoEmbedIframe(iframeEl) {
    if (!iframeEl) return;
    if (iframeEl.getAttribute('src')) {
      iframeEl.removeAttribute('src');
    }
    const wrap = iframeEl.closest('.video-frame-wrap, .bonus-video-stage');
    const cover = wrap ? wrap.querySelector('.story-video-cover') : null;
    if (cover) {
      cover.classList.remove('is-hidden');
      cover.removeAttribute('aria-hidden');
    }
  }

  function pauseWorkspaceVideo() {
    const vid = document.getElementById('workspaceVideoPlayer');
    if (vid && typeof vid.pause === 'function') {
      try { vid.pause(); } catch (_) {}
    }
    const embed = document.getElementById('workspaceVideoEmbed');
    if (embed) {
      stopVideoEmbedIframe(embed);
    }
  }

  function pauseBonusVideos() {
    if (window.LinguaBackend && typeof window.LinguaBackend.closeVideoFullscreen === 'function') {
      try { window.LinguaBackend.closeVideoFullscreen(); } catch (_) {}
    }
    const bonusPanel = document.getElementById('panel-bonus');
    if (!bonusPanel) return;
    bonusPanel.querySelectorAll('video').forEach((v) => {
      if (v && typeof v.pause === 'function') {
        try { v.pause(); } catch (_) {}
      }
    });
    bonusPanel.querySelectorAll('iframe[data-embed-src]').forEach((ifr) => {
      stopVideoEmbedIframe(ifr);
    });
  }

  function pauseOtherLessonVideos(activeEl) {
    const ws = document.getElementById('lessonWorkspace');
    if (!ws) return;
    ws.querySelectorAll('video').forEach((v) => {
      if (v && v !== activeEl && !v.paused && typeof v.pause === 'function') {
        try { v.pause(); } catch (_) {}
      }
    });
    ws.querySelectorAll('iframe[data-embed-src]').forEach((ifr) => {
      if (ifr && ifr !== activeEl) {
        stopVideoEmbedIframe(ifr);
      }
    });
  }

  function activateDeferredVideoElement(videoEl, preloadMode = 'metadata') {
    if (!videoEl) return false;
    const mode = preloadMode || 'metadata';
    const deferred = videoEl.dataset ? String(videoEl.dataset.deferredSrc || '').trim() : '';
    if (deferred) {
      videoEl.preload = mode;
      videoEl.setAttribute('preload', mode);
      if (!videoEl.getAttribute('src')) {
        videoEl.setAttribute('src', deferred);
        if (typeof videoEl.load === 'function') {
          try { videoEl.load(); } catch (_) {}
        }
      }
      delete videoEl.dataset.deferredSrc;
      return true;
    }
    if (mode === 'auto' && videoEl.preload !== 'auto') {
      videoEl.preload = 'auto';
      videoEl.setAttribute('preload', 'auto');
    } else if (mode === 'metadata' && (!videoEl.preload || videoEl.preload === 'none')) {
      videoEl.preload = 'metadata';
      videoEl.setAttribute('preload', 'metadata');
    }
    return false;
  }

  function attachVideoBufferingUi(videoEl, stageWrap) {
    if (!videoEl || !stageWrap) return null;
    let overlay = stageWrap.querySelector('.lp-video-loading-overlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.className = 'lp-video-loading-overlay';
      overlay.setAttribute('aria-hidden', 'true');
      overlay.innerHTML =
        '<div class="lp-video-spinner" role="progressbar" aria-label="Loading video"></div>' +
        '<span class="lp-video-loading-pill">Loading video…</span>';
      stageWrap.appendChild(overlay);
    }

    // Upgrade to unified slow-network video resilience overlay (buffering + 5s slow timeout + retry + TTS/tab fallback)
    if (window.LinguaAudio && typeof window.LinguaAudio.attachVideoResilience === 'function') {
      const resilience = window.LinguaAudio.attachVideoResilience(videoEl, stageWrap, {
        slowThresholdMs: 5000,
        getTtsText: () => {
          if (typeof activeLesson !== 'undefined' && activeLesson) {
            return String(activeLesson.chineseTitle || activeLesson.title || '').trim();
          }
          return '';
        },
        fallbackNote: 'Slow network? You can retry the video, listen with Mandarin voice, or study Reading & Writing tabs while it loads.',
        secondaryActionLabel: '📖 Open Practice Tabs',
        onSecondaryAction: () => {
          if (typeof switchWorkspaceTab === 'function') {
            switchWorkspaceTab('reading');
          }
        }
      });

      const setBuffering = (show) => {
        if (show) {
          resilience.setLoading();
        } else if (resilience.getState() !== 'error') {
          resilience.clear();
        }
      };
      videoEl._lpSetBuffering = setBuffering;
      videoEl._lpResilience = resilience;

      videoEl.addEventListener('play', () => {
        videoEl._lpUserInitiatedPlay = true;
        pauseOtherLessonVideos(videoEl);
        activateDeferredVideoElement(videoEl, 'auto');
      });
      videoEl.addEventListener('pause', () => {
        if (videoEl.readyState >= 2) {
          videoEl._lpUserInitiatedPlay = false;
        }
      });
      videoEl.addEventListener('ended', () => {
        videoEl._lpUserInitiatedPlay = false;
      });
      return setBuffering;
    }

    const setBuffering = (show) => {
      const visible = Boolean(show);
      overlay.classList.toggle('is-visible', visible);
      overlay.setAttribute('aria-hidden', visible ? 'false' : 'true');
    };
    videoEl._lpSetBuffering = setBuffering;

    videoEl.addEventListener('loadstart', () => {
      if (videoEl._lpUserInitiatedPlay && videoEl.readyState < 2) {
        setBuffering(true);
      }
    });
    videoEl.addEventListener('play', () => {
      videoEl._lpUserInitiatedPlay = true;
      pauseOtherLessonVideos(videoEl);
      activateDeferredVideoElement(videoEl, 'auto');
      if (videoEl.readyState < 2) {
        setBuffering(true);
      }
    });
    videoEl.addEventListener('waiting', () => {
      if ((videoEl._lpUserInitiatedPlay || !videoEl.paused) && videoEl.readyState < 3) {
        setBuffering(true);
      }
    });
    videoEl.addEventListener('stalled', () => {
      if ((videoEl._lpUserInitiatedPlay || !videoEl.paused) && videoEl.readyState < 2) {
        setBuffering(true);
      }
    });
    videoEl.addEventListener('seeking', () => {
      if (videoEl.readyState < 2) {
        setBuffering(true);
      }
    });
    videoEl.addEventListener('loadeddata', () => {
      if (videoEl.readyState >= 2) setBuffering(false);
    });
    videoEl.addEventListener('canplay', () => setBuffering(false));
    videoEl.addEventListener('canplaythrough', () => setBuffering(false));
    videoEl.addEventListener('playing', () => setBuffering(false));
    videoEl.addEventListener('timeupdate', () => {
      if (videoEl.currentTime > 0 && !videoEl.paused) {
        setBuffering(false);
      }
    });
    videoEl.addEventListener('pause', () => {
      if (videoEl.readyState >= 2) {
        videoEl._lpUserInitiatedPlay = false;
        setBuffering(false);
      }
    });
    videoEl.addEventListener('ended', () => {
      videoEl._lpUserInitiatedPlay = false;
      setBuffering(false);
    });
    videoEl.addEventListener('error', () => {
      const exhausted = videoEl.dataset && videoEl.dataset.lpMediaExhausted === '1';
      if (exhausted) {
        videoEl._lpUserInitiatedPlay = false;
        setBuffering(false);
      }
    });

    return setBuffering;
  }

  function activateBonusTabVideos() {
    const bonusPanel = document.getElementById('panel-bonus');
    if (!bonusPanel) return;
    disconnectBonusVideoObserver();
    const vids = Array.from(bonusPanel.querySelectorAll('video[data-bonus-video-idx]'));
    if (!vids.length) return;

    // Preload metadata for active/first bonus video first; stream full video on click
    activateDeferredVideoElement(vids[0], 'metadata');

    // Lazy-load extra bonus videos near viewport with metadata preload
    if (vids.length > 1 && typeof window.IntersectionObserver === 'function') {
      bonusVideoObserver = new window.IntersectionObserver(
        (entries) => {
          entries.forEach((entry) => {
            if (!entry.isIntersecting) return;
            const targetVid = entry.target;
            activateDeferredVideoElement(targetVid, 'metadata');
            if (bonusVideoObserver) bonusVideoObserver.unobserve(targetVid);
          });
        },
        { rootMargin: '250px 0px', threshold: 0.01 }
      );
      vids.slice(1).forEach((v) => {
        if (v.dataset && v.dataset.deferredSrc) {
          bonusVideoObserver.observe(v);
        }
      });
    }
  }

  const WORKSPACE_TAB_LABELS = {
    video: 'Lesson Video',
    listening: 'Listening',
    reading: 'Reading',
    writing: 'Writing',
    speaking: 'Speaking',
    bonus: 'Bonus'
  };

  const WORKSPACE_TAB_BASE_TEXT = {
    video: '📺 Video Lesson',
    listening: '🎧 Listening',
    reading: '📖 Reading',
    writing: '🖌️ Writing',
    speaking: '🎤 Speaking',
    bonus: '✨ Bonus'
  };

  const tabSessionSatisfiedByLesson = Object.create(null);

  function normalizeTabProgressLessonKey(lessonId) {
    return String(lessonId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 128);
  }

  function getTabProgressLocalStorageKey() {
    const uid = window.LinguaAuth?.getState?.()?.user?.uid;
    return uid ? `linguapath_tab_progress_${uid}` : 'linguapath_tab_progress_guest';
  }

  function readLocalTabProgressMap() {
    try {
      const raw = localStorage.getItem(getTabProgressLocalStorageKey());
      const parsed = raw ? JSON.parse(raw) : null;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function writeLocalTabProgressEntry(lessonId, entry) {
    const cleanId = normalizeTabProgressLessonKey(lessonId);
    if (!cleanId || !entry) return;
    try {
      const map = readLocalTabProgressMap();
      map[cleanId] = entry;
      localStorage.setItem(getTabProgressLocalStorageKey(), JSON.stringify(map));
    } catch (_) {}
  }

  function markWorkspaceTabSessionSatisfied(lessonId, tabName) {
    const cleanId = normalizeTabProgressLessonKey(lessonId);
    if (!cleanId || !tabName) return;
    if (!tabSessionSatisfiedByLesson[cleanId]) {
      tabSessionSatisfiedByLesson[cleanId] = {};
    }
    tabSessionSatisfiedByLesson[cleanId][tabName] = true;
  }

  function isLessonTabLockBypassed() {
    const st = window.LinguaAuth && typeof window.LinguaAuth.getState === 'function'
      ? window.LinguaAuth.getState()
      : null;
    const role = String(st?.profile?.role || st?.user?.role || '').trim().toLowerCase();
    return Boolean(st?.isAdmin || st?.isTeacher || role === 'admin' || role === 'teacher');
  }

  function getOrderedWorkspaceTabsForLesson(lesson) {
    if (!lesson) return ['video', 'listening', 'reading', 'writing', 'speaking'];
    const tabs = [];
    if (getLessonAccessTier(lesson) === 'full') tabs.push('video');
    tabs.push('listening', 'reading', 'writing', 'speaking');
    if (getLessonBonusItems(lesson).all.length > 0) tabs.push('bonus');
    return tabs;
  }

  const lastSyncedTabProgressSigByLesson = {};

  function getSavedLessonTabProgress(lessonId) {
    const cleanId = normalizeTabProgressLessonKey(lessonId);
    if (!cleanId) {
      return { completedTabs: [], totalTabs: 6, highestUnlockedTab: 'video', lastCompletedTab: '', progressPct: 0, isCompleted: false };
    }
    const localMap = readLocalTabProgressMap();
    const localTp = localMap[cleanId] || null;
    const authProg = window.LinguaAuth && typeof window.LinguaAuth.getUserProgress === 'function'
      ? window.LinguaAuth.getUserProgress()
      : null;
    const skillEntry = authProg?.skillProgress?.[cleanId] || null;
    const skillTp = skillEntry?.tabProgress || null;
    const userLpMap = window.LinguaAuth && typeof window.LinguaAuth.getLessonProgressMap === 'function'
      ? window.LinguaAuth.getLessonProgressMap()
      : null;
    const userTableTp = userLpMap
      ? (userLpMap[cleanId] || userLpMap[Object.keys(userLpMap).find((k) => normalizeTabProgressLessonKey(k) === cleanId) || ''] || null)
      : null;

    // Prefer whichever remote source (Users table lessonProgressJson vs userProgress.skillProgress.tabProgress) is newer or more complete
    let remoteTp = userTableTp || skillTp || null;
    if (userTableTp && skillTp) {
      const uMs = Date.parse(String(userTableTp.updatedAt || '')) || 0;
      const sMs = Date.parse(String(skillTp.updatedAt || '')) || 0;
      const uReset = Number(userTableTp.progressPct) === 0 && (!Array.isArray(userTableTp.completedTabs) || userTableTp.completedTabs.length === 0) && !userTableTp.isCompleted;
      const sReset = Number(skillTp.progressPct) === 0 && (!Array.isArray(skillTp.completedTabs) || skillTp.completedTabs.length === 0) && !skillTp.isCompleted;
      if (uReset && uMs >= sMs) remoteTp = userTableTp;
      else if (sReset && sMs > uMs) remoteTp = skillTp;
      else {
        const unionRemoteTabs = Array.from(new Set([
          ...(Array.isArray(userTableTp.completedTabs) ? userTableTp.completedTabs : []),
          ...(Array.isArray(skillTp.completedTabs) ? skillTp.completedTabs : [])
        ]));
        remoteTp = {
          ...(uMs >= sMs ? userTableTp : skillTp),
          completedTabs: unionRemoteTabs,
          totalTabs: Math.max(Number(userTableTp.totalTabs) || 0, Number(skillTp.totalTabs) || 0, unionRemoteTabs.length) || undefined,
          progressPct: Math.max(Number(userTableTp.progressPct) || 0, Number(skillTp.progressPct) || 0),
          isCompleted: Boolean(userTableTp.isCompleted || skillTp.isCompleted),
          updatedAt: uMs >= sMs ? (userTableTp.updatedAt || skillTp.updatedAt) : (skillTp.updatedAt || userTableTp.updatedAt)
        };
      }
    }

    const localMs = Date.parse(String(localTp?.updatedAt || '')) || 0;
    const remoteMs = Date.parse(String(remoteTp?.updatedAt || '')) || 0;
    const localIsReset =
      Boolean(localTp) && Number(localTp.progressPct) === 0 && !localTp.isCompleted && (!Array.isArray(localTp.completedTabs) || localTp.completedTabs.length === 0);
    const remoteIsReset =
      Boolean(remoteTp) && Number(remoteTp.progressPct) === 0 && !remoteTp.isCompleted && (!Array.isArray(remoteTp.completedTabs) || remoteTp.completedTabs.length === 0);

    if (localIsReset && (!remoteTp || localMs >= remoteMs)) {
      return {
        completedTabs: [],
        totalTabs: Number(localTp.totalTabs) || 6,
        highestUnlockedTab: String(localTp.highestUnlockedTab || 'video'),
        lastCompletedTab: '',
        progressPct: 0,
        isCompleted: false
      };
    }
    if (remoteIsReset && (!localTp || remoteMs >= localMs)) {
      const resetObj = {
        lessonId: cleanId,
        completedTabs: [],
        totalTabs: Number(remoteTp.totalTabs) || 6,
        highestUnlockedTab: String(remoteTp.highestUnlockedTab || 'video'),
        lastCompletedTab: '',
        progressPct: 0,
        isCompleted: false,
        updatedAt: String(remoteTp.updatedAt || new Date().toISOString())
      };
      writeLocalTabProgressEntry(cleanId, resetObj);
      return {
        completedTabs: [],
        totalTabs: resetObj.totalTabs,
        highestUnlockedTab: resetObj.highestUnlockedTab,
        lastCompletedTab: '',
        progressPct: 0,
        isCompleted: false
      };
    }

    const mergedCompleted = Array.from(
      new Set([
        ...(Array.isArray(localTp?.completedTabs) ? localTp.completedTabs : []),
        ...(Array.isArray(remoteTp?.completedTabs) ? remoteTp.completedTabs : [])
      ])
    ).filter((t) => Boolean(WORKSPACE_TAB_LABELS[t]));

    const allOrder = ['video', 'listening', 'reading', 'writing', 'speaking', 'bonus'];
    const localHighestIdx = allOrder.indexOf(String(localTp?.highestUnlockedTab || ''));
    const remoteHighestIdx = allOrder.indexOf(String(remoteTp?.highestUnlockedTab || ''));
    const highestIdx = Math.max(localHighestIdx, remoteHighestIdx);

    const localLastIdx = allOrder.indexOf(String(localTp?.lastCompletedTab || ''));
    const remoteLastIdx = allOrder.indexOf(String(remoteTp?.lastCompletedTab || ''));
    const lastIdx = Math.max(localLastIdx, remoteLastIdx);

    const isCompleted = Boolean(localTp?.isCompleted || remoteTp?.isCompleted);
    const totalTabs = Math.max(
      mergedCompleted.length,
      Number(remoteTp?.totalTabs) || 0,
      Number(localTp?.totalTabs) || 0
    );
    const computedPct = isCompleted
      ? 100
      : totalTabs > 0 && mergedCompleted.length > 0
      ? Math.round((mergedCompleted.length / totalTabs) * 100)
      : Math.max(Number(localTp?.progressPct) || 0, Number(remoteTp?.progressPct) || 0);

    return {
      completedTabs: mergedCompleted,
      totalTabs: totalTabs || undefined,
      highestUnlockedTab: highestIdx >= 0 ? allOrder[highestIdx] : 'video',
      lastCompletedTab: lastIdx >= 0 ? allOrder[lastIdx] : (mergedCompleted[mergedCompleted.length - 1] || ''),
      progressPct: Math.max(0, Math.min(100, Math.round(computedPct))),
      isCompleted
    };
  }

  function getOngoingWorkspaceTabForLesson(lesson) {
    const ordered = getOrderedWorkspaceTabsForLesson(lesson);
    if (!lesson || !ordered.length) return 'video';
    const tabState = computeLessonTabProgressState(lesson);
    const completedSet = new Set(tabState.completedTabs || []);
    const firstIncomplete = ordered.find((t) => !completedSet.has(t));
    let target = firstIncomplete || tabState.highestUnlockedTab || ordered[0];
    if (!isLessonTabLockBypassed()) {
      const targetIdx = ordered.indexOf(target);
      const maxIdx = ordered.indexOf(tabState.highestUnlockedTab);
      if (maxIdx >= 0 && (targetIdx === -1 || targetIdx > maxIdx)) {
        target = tabState.highestUnlockedTab || ordered[0];
      }
    }
    return target;
  }

  function getLessonLaunchInfo(lesson) {
    if (!lesson || !lesson.id) {
      return { mode: 'start', targetTab: 'video', pct: 0 };
    }
    const ordered = getOrderedWorkspaceTabsForLesson(lesson);
    const firstTab = ordered[0] || 'video';
    const isLessonDone = isCurriculumLessonCompleted(lesson.id);
    const tabState = computeLessonTabProgressState(lesson);
    const pct = isLessonDone ? 100 : Math.max(0, Math.min(100, Number(tabState.progressPct) || 0));

    if (isLessonDone || pct >= 100) {
      return { mode: 'restart', targetTab: firstTab, pct: 100 };
    }
    const hasOngoingProgress =
      pct > 0 ||
      Boolean(tabState.lastCompletedTab) ||
      (tabState.completedTabs && tabState.completedTabs.length > 0) ||
      (tabState.highestUnlockedTab && tabState.highestUnlockedTab !== firstTab);
    if (hasOngoingProgress) {
      return { mode: 'continue', targetTab: getOngoingWorkspaceTabForLesson(lesson), pct };
    }
    return { mode: 'start', targetTab: firstTab, pct: 0 };
  }

  function restartCurriculumLessonProgress(lesson) {
    if (!lesson || !lesson.id) return;
    const cleanId = normalizeTabProgressLessonKey(lesson.id);
    const ordered = getOrderedWorkspaceTabsForLesson(lesson);
    const firstTab = ordered[0] || 'video';
    const nowIso = new Date().toISOString();

    // 1. Clear in-memory session state across all tabs for this lesson
    if (cleanId && tabSessionSatisfiedByLesson[cleanId]) {
      delete tabSessionSatisfiedByLesson[cleanId];
    }
    exerciseAnswersState = { listening: {}, reading: {} };
    activeWordSlotScores = {};
    Object.keys(pronunciationSessionScores || {}).forEach((pk) => {
      const prefix = String(pk || '').split('_')[0];
      if (isSameLessonId(prefix, lesson.id) || pk.startsWith(`${lesson.id}_`)) {
        delete pronunciationSessionScores[pk];
      }
    });

    // 2. Clear local scoped lesson progress record
    try {
      const storageKey = getScopedProgressKey();
      const allProgress = JSON.parse(localStorage.getItem(storageKey) || '{}');
      Object.keys(allProgress).forEach((k) => {
        if (isSameLessonId(k, lesson.id)) {
          delete allProgress[k];
        }
      });
      localStorage.setItem(storageKey, JSON.stringify(allProgress));
    } catch (_) {}

    // 3. Reset local tab progress entry back to 0% & Tab 1
    writeLocalTabProgressEntry(lesson.id, {
      lessonId: lesson.id,
      completedTabs: [],
      highestUnlockedTab: firstTab,
      lastCompletedTab: '',
      progressPct: 0,
      updatedAt: nowIso
    });

    // 4. Clear guest learning state video watch map if not signed in
    try {
      const rawGuest = localStorage.getItem('linguapath_learning_state_guest');
      if (rawGuest) {
        const parsedGuest = JSON.parse(rawGuest);
        let vp = {};
        try {
          vp = parsedGuest.videoProgressJson ? JSON.parse(parsedGuest.videoProgressJson) : {};
        } catch (_) {}
        Object.keys(vp).forEach((vk) => {
          if (isSameLessonId(vk, lesson.id)) {
            const resetVids = {};
            Object.keys(vp[vk] || {}).forEach((vidKey) => {
              resetVids[vidKey] = { status: 'new', maxPct: 0, updatedAt: nowIso };
            });
            vp[vk] = resetVids;
          }
        });
        parsedGuest.lastLessonId = lesson.id;
        parsedGuest.lastLessonTab = firstTab;
        parsedGuest.lastLessonVideoIndex = 0;
        parsedGuest.videoProgressJson = JSON.stringify(vp);
        parsedGuest.lastLessonUpdatedAt = nowIso;
        localStorage.setItem('linguapath_learning_state_guest', JSON.stringify(parsedGuest));
      }
    } catch (_) {}

    // 5. Sync full 0% reset (tabProgress + completedLessonIds + video watch map) via LinguaAuth
    if (isAuthenticatedMember() && window.LinguaAuth && typeof window.LinguaAuth.resetLessonProgress === 'function') {
      const totalTabsCount = getOrderedWorkspaceTabsForLesson(lesson).length || 6;
      delete lastSyncedTabProgressSigByLesson[normalizeTabProgressLessonKey(lesson.id)];
      void window.LinguaAuth.resetLessonProgress(lesson.id, firstTab, totalTabsCount).catch(() => {});
    }

    if (window.LinguaAuthUI && typeof window.LinguaAuthUI.syncMemberMenuTools === 'function') {
      window.LinguaAuthUI.syncMemberMenuTools();
    }
    renderLessonGrid();
  }

  function getLessonTabCounts(lesson, tabName) {
    if (!lesson) return { total: 0, done: 0 };
    const lid = lesson.id;
    if (tabName === 'video') {
      if (getLessonAccessTier(lesson) !== 'full') return { total: 0, done: 0 };
      const vids = getLessonVideoItems(lesson);
      const done = vids.reduce((acc, _, idx) => acc + (getVideoWatchStatus(lid, idx).status === 'complete' ? 1 : 0), 0);
      return { total: vids.length, done };
    }
    if (tabName === 'listening') {
      const list = allExercises.filter((ex) => isSameLessonId(ex.lessonId || ex.lesson_id, lid) && isListeningExerciseType(ex.type));
      const done = Object.keys(exerciseAnswersState.listening || {}).length;
      return { total: list.length, done };
    }
    if (tabName === 'reading') {
      const list = allExercises.filter((ex) => {
        if (!isSameLessonId(ex.lessonId || ex.lesson_id, lid)) return false;
        const t = String(ex.type || '').trim().toLowerCase();
        return (
          !isListeningExerciseType(t) &&
          t !== 'pinyin-write' &&
          t !== 'write-hanzi' &&
          t !== 'component-match' &&
          t !== 'sentence-translate' &&
          t !== 'question-from-answer' &&
          t !== 'describe-picture' &&
          t !== 'speak-make-sentence'
        );
      });
      const done = Object.keys(exerciseAnswersState.reading || {}).length;
      return { total: list.length, done };
    }
    if (tabName === 'writing') {
      const adminChars = allWriting.filter((w) => isSameLessonId(w.lessonId || w.lesson_id, lid));
      const vocabChars = allVocabulary.filter((v) => isSameLessonId(v.lessonId || v.lesson_id, lid));
      const lessonEx = allExercises.filter((ex) => isSameLessonId(ex.lessonId || ex.lesson_id, lid));
      const pinyinEx = lessonEx.filter((ex) => {
        const t = String(ex.type || '').trim().toLowerCase();
        return t === 'pinyin-write' || t === 'write-hanzi';
      });
      const translateEx = lessonEx.filter((ex) => String(ex.type || '').trim().toLowerCase() === 'sentence-translate');
      const qfaEx = lessonEx.filter((ex) => String(ex.type || '').trim().toLowerCase() === 'question-from-answer');
      const picEx = lessonEx.filter((ex) => String(ex.type || '').trim().toLowerCase() === 'describe-picture');
      const compEx = lessonEx.filter((ex) => String(ex.type || '').trim().toLowerCase() === 'component-match');
      const total = adminChars.length + vocabChars.length + pinyinEx.length + translateEx.length + qfaEx.length + picEx.length + compEx.length;
      const cleanId = normalizeTabProgressLessonKey(lid);
      const slotDone = activeLesson && isSameLessonId(activeLesson.id, lid)
        ? Object.values(activeWordSlotScores || {}).some((s) => s && s.completed)
        : false;
      const hasWritingSectionAnswer = Object.keys(exerciseAnswersState || {}).some(
        (k) => String(k || '').startsWith('writing') && Object.keys(exerciseAnswersState[k] || {}).length > 0
      );
      const done =
        (tabSessionSatisfiedByLesson[cleanId] && tabSessionSatisfiedByLesson[cleanId].writing) ||
        slotDone ||
        hasWritingSectionAnswer
          ? 1
          : 0;
      return { total, done };
    }
    if (tabName === 'speaking') {
      const sentences = getLessonPronunciationSentences(lesson);
      const speakSentenceEx = getLessonSpeakMakeSentenceExercises(lesson);
      const cleanId = normalizeTabProgressLessonKey(lid);
      const hasPronScore = Object.keys(pronunciationSessionScores || {}).some((k) => k.startsWith(`${lid}_`));
      const hasSpeakSub = speakSentenceEx.some((ex, idx) => {
        const exSource = ex.isExtra ? 'extra' : 'standard';
        const stableOrder = Number(ex.order) > 0 ? Number(ex.order) : idx + 1;
        const k = getExerciseSubmissionKey(exSource, getStableExerciseId(ex, 'speaking-make-sentence', stableOrder));
        return Boolean(localSpeakingStateByKey[k] || myExerciseSubmissionsByKey[k]);
      });
      const done =
        (tabSessionSatisfiedByLesson[cleanId] && tabSessionSatisfiedByLesson[cleanId].speaking) ||
        hasPronScore ||
        hasSpeakSub
          ? 1
          : 0;
      return { total: sentences.length + speakSentenceEx.length, done };
    }
    return { total: 0, done: 0 };
  }

  function isWorkspaceTabSatisfied(lesson, tabName) {
    if (!lesson || !tabName) return false;
    if (isCurriculumLessonCompleted(lesson.id)) return true;
    const saved = getSavedLessonTabProgress(lesson.id);
    if (saved.completedTabs.includes(tabName)) return true;
    if (tabName === 'bonus') return true;
    const counts = getLessonTabCounts(lesson, tabName);
    if (counts.total === 0) return true;
    if (tabName === 'video' || tabName === 'listening' || tabName === 'reading') {
      return counts.done >= counts.total;
    }
    return counts.done >= 1;
  }

  function getWorkspaceTabLockHint(lesson, tabName) {
    const counts = getLessonTabCounts(lesson, tabName);
    if (tabName === 'video') {
      if (counts.total >= 2) {
        return `Watch all ${counts.total} videos (${counts.done}/${counts.total}) or click "Mark as Watched" to continue.`;
      }
      return 'Watch the lesson video or click "✓ Mark as Watched" to unlock Listening.';
    }
    if (tabName === 'listening') {
      return `Answer all ${counts.total} Listening questions (${counts.done}/${counts.total} answered) to unlock Reading.`;
    }
    if (tabName === 'reading') {
      return `Answer all ${counts.total} Reading questions (${counts.done}/${counts.total} answered) to unlock Writing.`;
    }
    if (tabName === 'writing') {
      return 'Complete at least 1 Stroke Writing word or submit a Writing exercise to unlock Speaking.';
    }
    if (tabName === 'speaking') {
      return 'Record or evaluate at least 1 Speaking sentence to unlock the next step.';
    }
    return `Complete ${WORKSPACE_TAB_LABELS[tabName] || 'this section'} first to continue.`;
  }

  function computeLessonTabProgressState(lesson) {
    const orderedTabs = getOrderedWorkspaceTabsForLesson(lesson);
    if (!lesson || !orderedTabs.length) {
      return {
        orderedTabs: orderedTabs,
        completedTabs: [],
        highestUnlockedTab: orderedTabs[0] || 'video',
        lastCompletedTab: '',
        progressPct: 0,
        isCompleted: false
      };
    }
    const isCompleted = isCurriculumLessonCompleted(lesson.id);
    if (isCompleted) {
      return {
        orderedTabs,
        completedTabs: [...orderedTabs],
        highestUnlockedTab: orderedTabs[orderedTabs.length - 1],
        lastCompletedTab: orderedTabs[orderedTabs.length - 1],
        progressPct: 100,
        isCompleted: true
      };
    }

    const saved = getSavedLessonTabProgress(lesson.id);
    const completedSet = new Set(saved.completedTabs.filter((t) => orderedTabs.includes(t)));
    let highestIdx = orderedTabs.indexOf(saved.highestUnlockedTab);
    if (highestIdx < 0) highestIdx = 0;

    // Ensure sequential consistency: if a tab up to highestIdx is already satisfied, reflect it
    for (let i = 0; i <= highestIdx && i < orderedTabs.length; i++) {
      const t = orderedTabs[i];
      if (isWorkspaceTabSatisfied(lesson, t)) {
        completedSet.add(t);
      }
    }

    const completedTabs = orderedTabs.filter((t) => completedSet.has(t));
    const progressPct = orderedTabs.length
      ? Math.min(100, Math.round((completedTabs.length / orderedTabs.length) * 100))
      : 0;
    const lastCompletedTab = completedTabs.length
      ? completedTabs[completedTabs.length - 1]
      : (saved.lastCompletedTab && orderedTabs.includes(saved.lastCompletedTab) ? saved.lastCompletedTab : '');

    return {
      orderedTabs,
      completedTabs,
      highestUnlockedTab: orderedTabs[highestIdx] || orderedTabs[0],
      lastCompletedTab,
      progressPct: Math.max(saved.progressPct || 0, progressPct),
      isCompleted: false
    };
  }

  function persistLessonTabProgressUpdate(lesson, nextState) {
    if (!lesson || !lesson.id || !nextState) return;
    const ordered = getOrderedWorkspaceTabsForLesson(lesson);
    const totalTabs = Math.max(
      1,
      Number(nextState.totalTabs) || ordered.length || 6
    );
    const completedTabs = Array.isArray(nextState.completedTabs) ? nextState.completedTabs : [];
    const isCompleted = Boolean(
      nextState.isCompleted || (totalTabs > 0 && completedTabs.length >= totalTabs) || Number(nextState.progressPct) >= 100
    );
    const progressPct = isCompleted
      ? 100
      : totalTabs > 0
      ? Math.max(0, Math.min(100, Math.round((completedTabs.length / totalTabs) * 100)))
      : Math.max(0, Math.min(100, Math.round(Number(nextState.progressPct) || 0)));
    const payload = {
      lessonId: lesson.id,
      completedTabs,
      totalTabs,
      highestUnlockedTab: nextState.highestUnlockedTab,
      lastCompletedTab: nextState.lastCompletedTab,
      progressPct,
      isCompleted,
      updatedAt: new Date().toISOString()
    };
    const sigKey = normalizeTabProgressLessonKey(lesson.id);
    lastSyncedTabProgressSigByLesson[sigKey] = `${completedTabs.join(',')}|${totalTabs}|${payload.highestUnlockedTab}|${progressPct}|${isCompleted}`;
    writeLocalTabProgressEntry(lesson.id, payload);
    if (isAuthenticatedMember() && window.LinguaAuth && typeof window.LinguaAuth.recordLessonTabProgress === 'function') {
      window.LinguaAuth.recordLessonTabProgress(payload).catch(() => {});
    }
  }

  function advanceLessonTabProgress(lesson, completedTab, nextUnlockedTab) {
    if (!lesson || !lesson.id) return;
    const ordered = getOrderedWorkspaceTabsForLesson(lesson);
    const curState = computeLessonTabProgressState(lesson);
    const completedSet = new Set(curState.completedTabs);
    if (completedTab && ordered.includes(completedTab)) {
      completedSet.add(completedTab);
    }
    const curHighIdx = Math.max(0, ordered.indexOf(curState.highestUnlockedTab));
    const nextIdx = nextUnlockedTab ? ordered.indexOf(nextUnlockedTab) : curHighIdx;
    const finalHighIdx = Math.max(curHighIdx, nextIdx);
    const completedTabs = ordered.filter((t) => completedSet.has(t));
    const isCompleted = ordered.length > 0 && completedTabs.length >= ordered.length;
    const progressPct = isCompleted
      ? 100
      : ordered.length
      ? Math.min(100, Math.round((completedTabs.length / ordered.length) * 100))
      : 0;
    const lastCompletedTab = completedTabs.length ? completedTabs[completedTabs.length - 1] : '';
    const nextPayload = {
      completedTabs,
      totalTabs: ordered.length,
      highestUnlockedTab: ordered[finalHighIdx] || ordered[0],
      lastCompletedTab,
      progressPct: Math.max(curState.progressPct || 0, progressPct),
      isCompleted
    };
    persistLessonTabProgressUpdate(lesson, nextPayload);
    refreshWorkspaceTabGatingUI(lesson);
  }

  function handleWorkspaceNextTabClick(fromTab, toTab) {
    if (!activeLesson) return;
    if (!isLessonTabLockBypassed() && !isWorkspaceTabSatisfied(activeLesson, fromTab)) {
      const msg = getWorkspaceTabLockHint(activeLesson, fromTab);
      if (window.LinguaAuthUI && typeof window.LinguaAuthUI.showToast === 'function') {
        window.LinguaAuthUI.showToast(msg, 'error');
      }
      refreshWorkspaceTabGatingUI(activeLesson);
      return;
    }
    advanceLessonTabProgress(activeLesson, fromTab, toTab);
    switchWorkspaceTab(toTab);
  }

  function refreshWorkspaceTabGatingUI(lessonTarget) {
    const lesson = lessonTarget || activeLesson;
    if (!lesson) return;

    const bypassed = isLessonTabLockBypassed();
    const savedBefore = getSavedLessonTabProgress(lesson.id);
    const state = computeLessonTabProgressState(lesson);
    const ordered = state.orderedTabs;
    const highestIdx = Math.max(0, ordered.indexOf(state.highestUnlockedTab));

    // Reconcile any tab that became satisfied in live state (including active tab or watched video)
    const updatedSet = new Set(state.completedTabs);
    if (
      ordered.includes(activeWorkspaceTab) &&
      !updatedSet.has(activeWorkspaceTab) &&
      isWorkspaceTabSatisfied(lesson, activeWorkspaceTab) &&
      activeWorkspaceTab !== 'bonus'
    ) {
      updatedSet.add(activeWorkspaceTab);
    }
    const updatedCompleted = ordered.filter((t) => updatedSet.has(t));
    const updatedIsCompleted = Boolean(state.isCompleted || (ordered.length > 0 && updatedCompleted.length >= ordered.length));
    const updatedPct = updatedIsCompleted
      ? 100
      : ordered.length
      ? Math.min(100, Math.round((updatedCompleted.length / ordered.length) * 100))
      : 0;
    const lastDoneIdx = updatedCompleted.length ? ordered.indexOf(updatedCompleted[updatedCompleted.length - 1]) : -1;
    const nextUnlockedIdx = Math.min(ordered.length - 1, Math.max(highestIdx, lastDoneIdx >= 0 ? lastDoneIdx + 1 : 0));
    const nextHighestTab = ordered[nextUnlockedIdx] || state.highestUnlockedTab;
    const nextLastCompletedTab = updatedCompleted[updatedCompleted.length - 1] || state.lastCompletedTab;

    state.completedTabs = updatedCompleted;
    state.highestUnlockedTab = nextHighestTab;
    state.lastCompletedTab = nextLastCompletedTab;
    state.progressPct = updatedPct;
    state.isCompleted = updatedIsCompleted;

    // Persist to Users table whenever live computed progress exceeds or adds tabs beyond saved remote state
    const cleanSigKey = normalizeTabProgressLessonKey(lesson.id);
    const nextSig = `${updatedCompleted.join(',')}|${ordered.length}|${nextHighestTab}|${updatedPct}|${updatedIsCompleted}`;
    const savedTabsSet = new Set(Array.isArray(savedBefore.completedTabs) ? savedBefore.completedTabs : []);
    const hasNewCompletedTab = updatedCompleted.some((t) => !savedTabsSet.has(t));
    const hasHigherPct = updatedPct > (Number(savedBefore.progressPct) || 0);
    const savedTotal = Number(savedBefore.totalTabs || 0);
    const effectiveTotalTabs = bonusSheetHydrated ? ordered.length : Math.max(ordered.length, savedTotal || 6);
    const needsTotalTabsSync = bonusSheetHydrated && updatedPct > 0 && savedTotal !== ordered.length;
    if (
      (hasNewCompletedTab || hasHigherPct || needsTotalTabsSync) &&
      lastSyncedTabProgressSigByLesson[cleanSigKey] !== nextSig
    ) {
      persistLessonTabProgressUpdate(lesson, {
        completedTabs: updatedCompleted,
        totalTabs: effectiveTotalTabs,
        highestUnlockedTab: nextHighestTab,
        lastCompletedTab: nextLastCompletedTab,
        progressPct: effectiveTotalTabs > 0 && updatedCompleted.length > 0 && !updatedIsCompleted
          ? Math.min(100, Math.round((updatedCompleted.length / effectiveTotalTabs) * 100))
          : updatedPct,
        isCompleted: updatedIsCompleted
      });
    }

    // 1. Update Workspace Tab Bar buttons (previous/unlocked clickable, future locked for students)
    document.querySelectorAll('.workspace-tab-btn').forEach((btn) => {
      const t = String(btn.dataset.tab || '').trim();
      const idx = ordered.indexOf(t);
      const baseText = WORKSPACE_TAB_BASE_TEXT[t] || btn.textContent.trim();
      if (idx === -1) return;

      const isDone = state.completedTabs.includes(t) || isWorkspaceTabSatisfied(lesson, t);
      const isUnlocked = bypassed || state.isCompleted || idx <= highestIdx;
      const isLocked = !isUnlocked;

      btn.classList.toggle('is-tab-locked', isLocked);
      btn.classList.toggle('is-tab-done', isDone && t !== activeWorkspaceTab);
      btn.setAttribute('aria-disabled', isLocked ? 'true' : 'false');
      if (isLocked) {
        const blockerTab = ordered[highestIdx];
        btn.title = `Complete ${WORKSPACE_TAB_LABELS[blockerTab] || 'previous section'} first to unlock ${WORKSPACE_TAB_LABELS[t] || t}`;
      } else {
        btn.title = '';
      }

      if (isLocked) {
        btn.textContent = `${baseText} 🔒`;
      } else if (isDone) {
        btn.textContent = `${baseText} ✓`;
      } else {
        btn.textContent = baseText;
      }
    });

    // 2. Update Bottom / Quick Next Buttons per tab
    const applyNextBtnState = (btnId, fromTab, unlockedLabel) => {
      const btn = document.getElementById(btnId);
      if (!btn) return;
      const canAdvance = bypassed || isWorkspaceTabSatisfied(lesson, fromTab);
      btn.disabled = !canAdvance;
      btn.classList.toggle('is-next-locked', !canAdvance);
      if (canAdvance) {
        btn.textContent = unlockedLabel;
        btn.title = '';
      } else {
        btn.title = getWorkspaceTabLockHint(lesson, fromTab);
        const shortReq = fromTab === 'video'
          ? '🔒 Watch / Mark Watched to Continue'
          : fromTab === 'listening' || fromTab === 'reading'
          ? '🔒 Answer All Questions to Continue'
          : fromTab === 'writing'
          ? '🔒 Complete Writing Practice to Continue'
          : '🔒 Complete Speaking to Finish';
        btn.textContent = shortReq;
      }
    };

    applyNextBtnState('btnNextToQuiz', 'video', 'Continue to Listening 🎧 →');
    applyNextBtnState('btnBottomNextToExercises', 'video', 'Continue to Listening 🎧 →');
    applyNextBtnState('btnNextToReading', 'listening', 'Continue to Reading 📖 →');
    applyNextBtnState('btnNextToWriting', 'reading', 'Continue to Writing 🖌️ →');
    applyNextBtnState('btnBottomNextToPronunciation', 'writing', 'Continue to Speaking 🎤 →');
    applyNextBtnState('btnPronGoToBonusEmpty', 'speaking', 'Continue to Bonus ✨ →');
    applyNextBtnState('btnPronGoToBonus', 'speaking', 'Continue to Bonus ✨ →');

    const speakingFinishBtn = document.getElementById('btnPronFinishLessonReview');
    if (speakingFinishBtn) {
      const canFinish = bypassed || isWorkspaceTabSatisfied(lesson, 'speaking');
      speakingFinishBtn.disabled = !canFinish;
      speakingFinishBtn.classList.toggle('is-next-locked', !canFinish);
      speakingFinishBtn.textContent = canFinish
        ? '✓ Finish Lesson & Leave Review'
        : '🔒 Complete Speaking to Finish';
    }

    const heroFinishBtn = document.getElementById('btnHeroFinishReview');
    if (heroFinishBtn) {
      const speakingDone = isWorkspaceTabSatisfied(lesson, 'speaking');
      const speakingIdx = ordered.indexOf('speaking');
      const canHeroFinish = bypassed || state.isCompleted || (highestIdx >= speakingIdx && speakingDone);
      heroFinishBtn.disabled = !canHeroFinish;
      heroFinishBtn.classList.toggle('is-next-locked', !canHeroFinish);
      heroFinishBtn.title = canHeroFinish ? '' : 'Complete all sections through Speaking to finish this lesson';
      heroFinishBtn.textContent = state.isCompleted
        ? '✓ Completed · Review'
        : canHeroFinish
        ? '✓ Finish & Review'
        : '🔒 Complete Steps to Finish';
    }

    // 3. Update Workspace Hero Progress Strip
    const strip = document.getElementById('workspaceProgressStrip');
    if (strip) {
      const doneCount = state.completedTabs.length;
      const totalCount = ordered.length;
      const lessonXp = getLessonXpValue(lesson);
      const earnedXp = lessonXp > 0 && state.progressPct > 0 ? Math.round((lessonXp * state.progressPct) / 100) : 0;
      const statusText = state.isCompleted
        ? 'All sections completed'
        : state.lastCompletedTab
        ? `Completed up to ${WORKSPACE_TAB_LABELS[state.lastCompletedTab] || state.lastCompletedTab}`
        : `Current step: ${WORKSPACE_TAB_LABELS[state.highestUnlockedTab] || 'Video'}`;

      strip.innerHTML = `
        <div class="workspace-progress-strip-top">
          <div class="workspace-progress-summary">
            <span class="workspace-progress-badge">${state.progressPct}%${lessonXp > 0 ? ` · ${earnedXp.toLocaleString()} / ${lessonXp.toLocaleString()} XP` : ''}</span>
            <strong>Lesson Progress</strong>
            <span class="workspace-progress-dot" aria-hidden="true">·</span>
            <span>${escapeHTML(statusText)} (${doneCount}/${totalCount})</span>
            ${bypassed ? '<span class="workspace-bypass-note">Instructor Preview Mode</span>' : ''}
          </div>
          <div class="workspace-progress-steps-inline">
            ${ordered
              .map((t, idx) => {
                const stepDone = state.completedTabs.includes(t) || isWorkspaceTabSatisfied(lesson, t);
                const stepCurrent = t === activeWorkspaceTab;
                const stepLocked = !bypassed && !state.isCompleted && idx > highestIdx;
                const cls = stepDone
                  ? 'is-done'
                  : stepCurrent
                  ? 'is-current'
                  : stepLocked
                  ? 'is-locked'
                  : 'is-open';
                const icon = stepDone ? '✓' : stepLocked ? '🔒' : '●';
                return `<span class="workspace-progress-step-tag ${cls}">${icon} ${escapeHTML(WORKSPACE_TAB_LABELS[t] || t)}</span>`;
              })
              .join('')}
          </div>
        </div>
        <div class="workspace-progress-bar-track">
          <div class="workspace-progress-bar-fill ${state.isCompleted ? 'is-complete' : ''}" style="width: ${state.progressPct}%;"></div>
        </div>
      `;
    }
  }

  function getSavedLearningState() {
    if (window.LinguaAuth && typeof window.LinguaAuth.getLearningState === 'function') {
      try {
        const st = window.LinguaAuth.getLearningState();
        if (st && typeof st === 'object') {
          return {
            lastLessonId: String(st.lastLessonId || '').trim(),
            lastLessonTab: String(st.lastLessonTab || '').trim().toLowerCase(),
            lastLessonVideoIndex: Math.max(0, Math.floor(Number(st.lastLessonVideoIndex) || 0)),
            videoProgress: st.videoProgress && typeof st.videoProgress === 'object' ? st.videoProgress : {},
            lastLessonUpdatedAt: String(st.lastLessonUpdatedAt || '').trim()
          };
        }
      } catch (_) {}
    }
    try {
      const guestRaw = localStorage.getItem('linguapath_learning_state_guest');
      if (guestRaw) {
        const parsed = JSON.parse(guestRaw);
        let vp = {};
        if (typeof parsed.videoProgressJson === 'string' && parsed.videoProgressJson) {
          try { vp = JSON.parse(parsed.videoProgressJson) || {}; } catch (_) {}
        } else if (parsed.videoProgress && typeof parsed.videoProgress === 'object') {
          vp = parsed.videoProgress;
        }
        return {
          lastLessonId: String(parsed.lastLessonId || '').trim(),
          lastLessonTab: String(parsed.lastLessonTab || '').trim().toLowerCase(),
          lastLessonVideoIndex: Math.max(0, Math.floor(Number(parsed.lastLessonVideoIndex) || 0)),
          videoProgress: vp,
          lastLessonUpdatedAt: String(parsed.lastLessonUpdatedAt || '').trim()
        };
      }
    } catch (_) {}
    try {
      const legacyRaw = localStorage.getItem('linguapath_active_lesson');
      if (legacyRaw) {
        const legacy = JSON.parse(legacyRaw);
        if (legacy && legacy.id) {
          return {
            lastLessonId: String(legacy.id || '').trim(),
            lastLessonTab: String(legacy.tab || '').trim().toLowerCase(),
            lastLessonVideoIndex: Math.max(0, Math.floor(Number(legacy.videoIndex) || 0)),
            videoProgress: {},
            lastLessonUpdatedAt: legacy.timestamp ? new Date(legacy.timestamp).toISOString() : ''
          };
        }
      }
    } catch (_) {}
    return {
      lastLessonId: '',
      lastLessonTab: '',
      lastLessonVideoIndex: 0,
      videoProgress: {},
      lastLessonUpdatedAt: ''
    };
  }

  function saveUserLearningState(patch, options = {}) {
    if (patch && patch.clearLastLesson) {
      try { localStorage.removeItem('linguapath_active_lesson'); } catch (_) {}
    } else if (patch && patch.lastLessonId) {
      const lessonForCache = allLessons.find((l) => isSameLessonId(l.id, patch.lastLessonId)) || activeLesson;
      try {
        localStorage.setItem('linguapath_active_lesson', JSON.stringify({
          id: patch.lastLessonId,
          course: lessonForCache ? getLessonCourse(lessonForCache) : activeCourseName,
          title: lessonForCache?.title || '',
          chineseTitle: lessonForCache?.chineseTitle || '',
          pinyin: lessonForCache?.pinyin || '',
          level: lessonForCache?.level || activeCourseName,
          category: lessonForCache ? getLessonCourse(lessonForCache) : activeCourseName,
          tab: patch.lastLessonTab || activeWorkspaceTab || 'video',
          videoIndex: typeof patch.lastLessonVideoIndex === 'number' ? patch.lastLessonVideoIndex : activeLessonVideoIndex,
          timestamp: Date.now()
        }));
      } catch (_) {}
    }

    if (window.LinguaAuth && typeof window.LinguaAuth.saveLearningState === 'function') {
      try {
        void window.LinguaAuth.saveLearningState(patch, options);
        return;
      } catch (_) {}
    }

    // Fallback when LinguaAuth hasn't mounted yet (guest mode)
    try {
      const cur = getSavedLearningState();
      const nextVp = { ...(cur.videoProgress || {}) };
      if (patch && patch.videoProgressPatch) {
        const vp = patch.videoProgressPatch;
        const lid = String(vp.lessonId || '').trim();
        const vk = String(vp.videoKey ?? '').trim();
        if (lid && vk) {
          const prevEntry = nextVp[lid]?.[vk];
          const nextStatus = prevEntry?.status === 'complete' || vp.status === 'complete' ? 'complete' : 'in_progress';
          const nextPct = Math.min(100, Math.max(prevEntry?.maxPct || 0, Number(vp.maxPct) || 0, nextStatus === 'complete' ? 90 : 0));
          nextVp[lid] = {
            ...(nextVp[lid] || {}),
            [vk]: { status: nextStatus, maxPct: nextPct, updatedAt: new Date().toISOString() }
          };
        }
      }
      localStorage.setItem('linguapath_learning_state_guest', JSON.stringify({
        lastLessonId: patch?.clearLastLesson ? '' : (patch?.lastLessonId !== undefined ? patch.lastLessonId : cur.lastLessonId),
        lastLessonTab: patch?.clearLastLesson ? '' : (patch?.lastLessonTab !== undefined ? patch.lastLessonTab : cur.lastLessonTab),
        lastLessonVideoIndex: patch?.clearLastLesson ? 0 : (patch?.lastLessonVideoIndex !== undefined ? patch.lastLessonVideoIndex : cur.lastLessonVideoIndex),
        videoProgressJson: JSON.stringify(nextVp),
        lastLessonUpdatedAt: new Date().toISOString()
      }));
    } catch (_) {}
  }

  function getLessonVideoProgressMapForLesson(lessonId) {
    if (!lessonId) return {};
    const st = getSavedLearningState();
    const vp = st.videoProgress || {};
    if (vp[lessonId] && typeof vp[lessonId] === 'object') {
      return vp[lessonId];
    }
    const matchingKey = Object.keys(vp).find((k) => isSameLessonId(k, lessonId));
    return matchingKey && vp[matchingKey] && typeof vp[matchingKey] === 'object' ? vp[matchingKey] : {};
  }

  function getVideoWatchStatus(lessonId, videoIdx) {
    const map = getLessonVideoProgressMapForLesson(lessonId);
    const entry = map[String(videoIdx)];
    if (!entry || typeof entry !== 'object') {
      return { status: 'new', maxPct: 0 };
    }
    const status = entry.status === 'complete' ? 'complete' : entry.status === 'in_progress' ? 'in_progress' : 'new';
    const maxPct = Math.max(0, Math.min(100, Math.round(Number(entry.maxPct) || 0)));
    return { status, maxPct };
  }

  function getVideoStatusBadgeSpec(status) {
    if (status === 'complete') {
      return { label: 'Complete', icon: '✓', cls: 'is-complete' };
    }
    if (status === 'in_progress') {
      return { label: 'In Progress', icon: '●', cls: 'is-in-progress' };
    }
    return { label: 'New', icon: '', cls: 'is-new' };
  }

  function refreshLessonVideoSidebarBadges(lesson) {
    const targetLesson = lesson || activeLesson;
    if (!targetLesson) return;
    const panel = document.getElementById('panel-video');
    if (!panel) return;
    const videoItems = getLessonVideoItems(targetLesson);
    let completedCount = 0;

    videoItems.forEach((_, idx) => {
      const info = getVideoWatchStatus(targetLesson.id, idx);
      if (info.status === 'complete') completedCount += 1;
      const spec = getVideoStatusBadgeSpec(info.status);
      const btn = panel.querySelector(`.lesson-video-menu-btn[data-lesson-video-idx="${idx}"]`);
      if (btn) {
        btn.classList.remove('status-complete', 'status-in-progress', 'status-new');
        btn.classList.add(`status-${info.status.replace('_', '-')}`);
        const numEl = btn.querySelector('.lesson-video-num');
        if (numEl) {
          numEl.textContent = info.status === 'complete' ? '✓' : String(idx + 1).padStart(2, '0');
        }
        const badgeEl = btn.querySelector('.lesson-video-status-badge');
        if (badgeEl) {
          badgeEl.className = `lesson-video-status-badge ${spec.cls}`;
          badgeEl.textContent = spec.icon ? `${spec.icon} ${spec.label}` : spec.label;
        }
      }
    });

    const metaEl = document.getElementById('lessonVideoSidebarMeta');
    if (metaEl && videoItems.length >= 2) {
      metaEl.textContent = `${completedCount} / ${videoItems.length} Completed · Part ${activeLessonVideoIndex + 1} of ${videoItems.length}`;
    }

    const markBtn = document.getElementById('btnMarkVideoWatched');
    if (markBtn) {
      const currentInfo = getVideoWatchStatus(targetLesson.id, activeLessonVideoIndex);
      const isDone = currentInfo.status === 'complete';
      markBtn.classList.toggle('is-complete', isDone);
      markBtn.setAttribute('aria-pressed', isDone ? 'true' : 'false');
      markBtn.textContent = isDone ? '✓ Watched (Complete)' : '✓ Mark as Watched';
    }
  }

  function recordLessonVideoProgress(lesson, videoIdx, desiredStatus, pct, opts = {}) {
    if (!lesson || !lesson.id) return;
    const idx = Math.max(0, Math.floor(Number(videoIdx) || 0));
    const current = getVideoWatchStatus(lesson.id, idx);
    const nextStatus = current.status === 'complete' || desiredStatus === 'complete' ? 'complete' : 'in_progress';
    const cleanPct = Math.max(
      current.maxPct || 0,
      Math.max(0, Math.min(100, Math.round(Number(pct) || (nextStatus === 'complete' ? 100 : 5)))),
      nextStatus === 'complete' ? 90 : 0
    );

    const statusChanged = current.status !== nextStatus;
    const significantPctJump = cleanPct - (current.maxPct || 0) >= 15;
    if (!statusChanged && !significantPctJump && !opts.force) {
      return;
    }

    saveUserLearningState(
      {
        lastLessonId: lesson.id,
        lastLessonTab: 'video',
        lastLessonVideoIndex: idx,
        videoProgressPatch: {
          lessonId: lesson.id,
          videoKey: String(idx),
          status: nextStatus,
          maxPct: cleanPct
        }
      },
      { immediate: Boolean(opts.immediate || nextStatus === 'complete' || statusChanged), silent: true }
    );

    refreshLessonVideoSidebarBadges(lesson);
    refreshWorkspaceTabGatingUI(lesson);
  }

  // --- Open Lesson Workspace (Core Sections + Auto-Hidden Bonus Section) ---
  function openLessonWorkspace(lessonId, updateUrl = true, resumeOptions = null) {
    const lesson = lessonId ? allLessons.find((l) => isSameLessonId(l.id, lessonId)) : getVisibleLessonsList()[0];
    if (!lesson || !isLessonVisibleForStudents(lesson)) return;

    const accessTier = getLessonAccessTier(lesson);

    // Gate Paid Lessons unless user has course access / per-lesson unlock / practice-only / admin
    if (accessTier === 'none') {
      const authState = window.LinguaAuth ? window.LinguaAuth.getState() : null;
      if (authState && !authState.ready && !updateUrl) {
        pendingDeepLinkLessonId = lesson.id;
        return;
      }
      if (window.LinguaAuthUI && typeof window.LinguaAuthUI.openSubscribeModal === 'function') {
        const pricing = resolveLessonPricing(lesson);
        window.LinguaAuthUI.openSubscribeModal({
          ...lesson,
          course: getLessonCourse(lesson),
          accessType: pricing.accessType,
          price: pricing.price
        });
      }
      return;
    }

    pauseCourseIntroVideo();
    pendingDeepLinkLessonId = null;
    activeLesson = lesson;
    activeCourseName = getLessonCourse(lesson);
    const allowVideo = applyWorkspaceVideoTabVisibility(lesson);
    const hasBonus = applyWorkspaceBonusTabVisibility(lesson);
    const videoItems = getLessonVideoItems(lesson);

    const requestedTab = String(resumeOptions?.tab || '').trim().toLowerCase();
    let initialTab = allowVideo ? 'video' : 'listening';
    if (requestedTab && WORKSPACE_TAB_LABELS[requestedTab]) {
      if (requestedTab === 'video' && !allowVideo) {
        initialTab = 'listening';
      } else if (requestedTab === 'bonus' && !hasBonus) {
        initialTab = allowVideo ? 'video' : 'speaking';
      } else {
        initialTab = requestedTab;
      }
    }

    if (!isLessonTabLockBypassed()) {
      const gating = computeLessonTabProgressState(lesson);
      const ordered = gating.orderedTabs;
      const reqIdx = ordered.indexOf(initialTab);
      const maxIdx = ordered.indexOf(gating.highestUnlockedTab);
      if (reqIdx === -1 || (maxIdx >= 0 && reqIdx > maxIdx)) {
        initialTab = gating.highestUnlockedTab || ordered[0];
      }
    }

    const requestedVideoIdx =
      resumeOptions && typeof resumeOptions.videoIndex === 'number' && Number.isFinite(resumeOptions.videoIndex)
        ? Math.max(0, Math.min(Math.max(0, videoItems.length - 1), Math.floor(resumeOptions.videoIndex)))
        : 0;

    activeWorkspaceTab = initialTab;
    activeLessonVideoIndex = requestedVideoIdx;
    activeWritingCharIndex = 0;
    activeWritingSource = 'admin';
    activeWritingGlyphIndex = 0;
    activeWritingWordKey = '';
    activeWordSlotScores = {};
    practiceAllWritingSequence = false;
    activeWritingSlotQueue = [];
    writingCustomInputNotice = '';
    if (writingAutoAdvanceTimer) {
      clearTimeout(writingAutoAdvanceTimer);
      writingAutoAdvanceTimer = null;
    }
    exerciseAnswersState = { listening: {}, reading: {} };
    localTranslationStateByKey = {};
    localSpeakingStateByKey = {};
    stopActiveSpeakSentenceRecorder({ cancel: true });
    deferredPronunciationRefreshPending = false;
    Object.keys(speakingRecordedDraftByKey).forEach((k) => {
      const draft = speakingRecordedDraftByKey[k];
      if (draft && draft.objectUrl) {
        try { URL.revokeObjectURL(draft.objectUrl); } catch (_) {}
      }
    });
    speakingRecordedDraftByKey = {};
    batchExtraExercises = [];
    myExerciseSubmissionsByKey = {};

    saveUserLearningState(
      {
        lastLessonId: lesson.id,
        lastLessonTab: initialTab,
        lastLessonVideoIndex: activeLessonVideoIndex
      },
      { immediate: true, silent: true }
    );

    const workspace = document.getElementById('lessonWorkspace');
    const curriculumSection = document.getElementById('curriculumListSection');

    if (workspace) {
      if (curriculumSection) curriculumSection.style.display = 'none';

      workspace.classList.add('active');
      workspace.style.display = 'block';

      renderWorkspaceHeader(lesson);
      if (allowVideo) {
        renderVideoSection(lesson, activeLessonVideoIndex);
      }
      renderListeningSection(lesson);
      renderReadingSection(lesson);
      renderWritingSection(lesson);
      renderPronunciationSection(lesson);
      if (hasBonus) {
        renderBonusSection(lesson, { force: true });
      }
      switchWorkspaceTab(initialTab, { skipSave: true });
      fetchBatchExtraExercisesAndSubmissions(lesson.id);
    } else {
      const subjQs = activeSubjectId ? `&subject=${encodeURIComponent(activeSubjectId)}` : '';
      window.location.href = `lessons.html?lesson=${encodeURIComponent(lesson.id)}${subjQs}`;
      return;
    }

    if (updateUrl) {
      const url = new URL(window.location);
      if (activeSubjectId) {
        url.searchParams.set('subject', activeSubjectId);
      }
      url.searchParams.set('lesson', lesson.id);
      url.searchParams.set('course', activeCourseName);
      window.history.pushState({}, '', url);
    }
  }

  function closeLessonWorkspace(updateUrl = true) {
    const workspace = document.getElementById('lessonWorkspace');
    const curriculumSection = document.getElementById('curriculumListSection');

    stopPronunciationRecording();
    pauseBonusVideos();
    closeBonusImageLightbox();

    if (workspace) {
      workspace.classList.remove('active');
      workspace.style.display = 'none';
    }

    if (curriculumSection) curriculumSection.style.display = 'block';

    pauseWorkspaceVideo();

    activeLesson = null;
    batchExtraExercises = [];
    myExerciseSubmissionsByKey = {};
    activeExtraFetchToken += 1;
    renderContinueLessonBanner();

    if (updateUrl) {
      const url = new URL(window.location);
      url.searchParams.delete('lesson');
      window.history.pushState({}, '', url);
    }
  }

  // --- Render Workspace Header ---
  function renderWorkspaceHeader(lesson) {
    const hero = document.getElementById('workspaceHeroHeader');
    if (!hero) return;

    const courseName = getLessonCourse(lesson);
    const catName = lesson.category || courseName || 'HSK 2';
    const isPracticeOnly = getLessonAccessTier(lesson) === 'practice';
    const lessonPracFmt = Number(resolveLessonPricing(lesson).practicePrice ?? 0).toLocaleString('en-US');

    const isWsDone = isCurriculumLessonCompleted(lesson.id);

    hero.innerHTML = `
      <div class="workspace-top-bar">
        <button type="button" class="btn-back-to-curriculum" id="btnBackToCurriculum">
          ← Back to ${escapeHTML(courseName)} Lessons
        </button>
        <div class="workspace-top-right">
          <div class="workspace-breadcrumbs">
            <span>Courses</span>
            <span class="sep">›</span>
            <span>${escapeHTML(courseName)}</span>
            <span class="sep">›</span>
            <span style="color: #ea580c;">${escapeHTML(lesson.title)}</span>
          </div>
          <button type="button" class="btn-workspace-finish ${isWsDone ? 'is-completed' : ''}" id="btnHeroFinishReview">
            ${isWsDone ? '✓ Completed · Review' : '✓ Finish &amp; Review'}
          </button>
        </div>
      </div>

      <div class="workspace-hero-meta">
        <span class="workspace-category-badge">${escapeHTML(catName)}</span>
        <span class="workspace-level-badge">⭐ ${escapeHTML(lesson.level || 'Beginner')}</span>
      </div>

      <h1 class="workspace-lesson-title">${escapeHTML(lesson.title)}</h1>

      ${lesson.chineseTitle ? `
        <div class="workspace-chinese-block">
          <span class="workspace-chinese-text chinese-kaiti" style="font-family: 'KaiTi', 'STKaiti', '楷体', 'Kaiti SC', 'Ma Shan Zheng', serif;">${escapeHTML(lesson.chineseTitle)}</span>
          ${lesson.pinyin ? `<span class="workspace-pinyin-text">${escapeHTML(lesson.pinyin)}</span>` : ''}
          ${lesson.meaning ? `<span class="workspace-meaning-text">• "${escapeHTML(lesson.meaning)}"</span>` : ''}
          ${String(lesson.fullAudio || lesson.full_audio || '').trim() || lesson.chineseTitle ? `<button type="button" class="btn-speak-line" title="Listen to lesson audio" id="btnSpeakLessonTitle" style="width: 32px; height: 32px; font-size: 0.9rem;">🔊</button>` : ''}
        </div>
      ` : ''}

      <p class="workspace-description">${escapeHTML(lesson.description || '')}</p>

      <div class="workspace-progress-strip" id="workspaceProgressStrip" aria-live="polite"></div>

      ${
        isPracticeOnly
          ? `<div class="practice-only-workspace-banner" role="status">
               <div>
                 <strong>Practice-Only Plan (${escapeHTML(lessonPracFmt)} Kyat):</strong> You have access to <strong>${getLessonBonusItems(lesson).all.length > 0 ? 'Listening, Reading, Writing, Speaking &amp; Bonus' : 'Listening, Reading, Writing &amp; Speaking'}</strong>. Main video lessons are excluded on this plan.
               </div>
               <button type="button" class="btn-upgrade-video" id="btnUpgradeFromWorkspaceBanner">Unlock Full Video</button>
             </div>`
          : ''
      }

      ${
        (() => {
          const wsPdfs = getCombinedLessonDownloadItems(lesson);
          if (!wsPdfs.length) return '';
          const isMulti = wsPdfs.length > 1;
          return `
            <div class="workspace-pdfs-panel" id="workspacePdfsPanel">
              <div class="workspace-pdfs-head">
                <div class="workspace-pdfs-title">
                  <span>📄 Lesson PDF${isMulti ? `s (${wsPdfs.length})` : wsPdfs[0].kind === 'slide' ? ' &amp; Teaching Slides' : ' Workbook'}</span>
                </div>
                <button type="button" class="btn-workspace-pdf" id="btnDownloadLessonPdf">
                  ${isMulti ? `Download All PDFs (${wsPdfs.length})` : 'Download Lesson PDF'}
                </button>
              </div>
              <div class="workspace-pdfs-list">
                ${wsPdfs
                  .map((pdf, idx) => {
                    const openUrl =
                      pdf.kind === 'pdf' && pdf.url ? getLessonPdfCandidateUrls(pdf.url)[0] || backendAssetUrl(pdf.url) : '';
                    return `
                      <div class="workspace-pdf-item">
                        <div class="workspace-pdf-item-info">
                          <div class="workspace-pdf-item-title" title="${escapeHTML(pdf.title)}">${escapeHTML(pdf.title)}</div>
                          <div class="workspace-pdf-item-file" title="${escapeHTML(pdf.filename)}">${escapeHTML(pdf.kind === 'slide' ? pdf.subtitle : pdf.filename)}</div>
                        </div>
                        <div class="workspace-pdf-item-actions">
                          <button type="button" class="workspace-pdf-dl-btn" data-ws-dl-pdf="${idx}">Download</button>
                          ${openUrl ? `<a href="${escapeHTML(openUrl)}" target="_blank" rel="noopener noreferrer" class="workspace-pdf-open-link">Open ↗</a>` : ''}
                        </div>
                      </div>
                    `;
                  })
                  .join('')}
              </div>
            </div>
          `;
        })()
      }
    `;

    document.getElementById('btnBackToCurriculum').onclick = () => closeLessonWorkspace();
    const wsPdfList = getCombinedLessonDownloadItems(lesson);
    const ensurePdfDownloadAccess = () => {
      const accessTier = getLessonAccessTier(lesson);
      if (accessTier !== 'none') return true;
      if (window.LinguaAuthUI && typeof window.LinguaAuthUI.openSubscribeModal === 'function') {
        window.LinguaAuthUI.openSubscribeModal(lesson);
      } else if (window.LinguaAuthUI && typeof window.LinguaAuthUI.showToast === 'function') {
        window.LinguaAuthUI.showToast('Please unlock this lesson or subscribe to download the Lesson PDF.', 'error');
      }
      return false;
    };
    const showWsPdfToast = (msg, kind) => {
      if ((kind === 'success' || kind === 'error') && window.LinguaAuthUI && typeof window.LinguaAuthUI.showToast === 'function') {
        window.LinguaAuthUI.showToast(msg, kind === 'error' ? 'error' : 'success');
      }
    };
    document.querySelectorAll('[data-ws-dl-pdf]').forEach((btn) => {
      btn.onclick = async () => {
        if (!ensurePdfDownloadAccess()) return;
        const idx = Number(btn.getAttribute('data-ws-dl-pdf'));
        const pdfItem = wsPdfList[idx];
        if (!pdfItem) return;
        const origText = btn.textContent;
        btn.disabled = true;
        btn.textContent = 'Downloading…';
        try {
          await downloadCombinedLessonItem(pdfItem, lesson, showWsPdfToast);
        } finally {
          btn.disabled = false;
          btn.textContent = origText;
        }
      };
    });
    const pdfBtn = document.getElementById('btnDownloadLessonPdf');
    if (pdfBtn) {
      pdfBtn.onclick = async () => {
        if (!ensurePdfDownloadAccess()) return;
        const origLabel = pdfBtn.textContent;
        pdfBtn.disabled = true;
        pdfBtn.textContent = wsPdfList.length > 1 ? `Downloading ${wsPdfList.length} PDFs…` : 'Downloading PDF…';
        try {
          await downloadAllLessonPdfs(wsPdfList, lesson, showWsPdfToast);
        } finally {
          pdfBtn.disabled = false;
          pdfBtn.textContent = origLabel;
        }
      };
    }
    const heroFinishBtn = document.getElementById('btnHeroFinishReview');
    if (heroFinishBtn) {
      heroFinishBtn.onclick = () => completeCurriculumLesson(lesson, { score: 100 });
    }
    const speakBtn = document.getElementById('btnSpeakLessonTitle');
    const heroUploadedAudio = String(lesson.fullAudio || lesson.full_audio || '').trim();
    const heroSpeakText = String(lesson.chineseTitle || '').trim();
    if (speakBtn && (heroUploadedAudio || heroSpeakText)) {
      speakBtn.onclick = () => playUploadedAudioUrl(heroUploadedAudio, 1.0, null, heroSpeakText);
    }
    const upgradeBannerBtn = document.getElementById('btnUpgradeFromWorkspaceBanner');
    if (upgradeBannerBtn) {
      upgradeBannerBtn.onclick = () => {
        if (window.LinguaAuthUI && typeof window.LinguaAuthUI.openSubscribeModal === 'function') {
          const pricing = resolveLessonPricing(lesson);
          window.LinguaAuthUI.openSubscribeModal({
            ...lesson,
            course: courseName,
            accessType: pricing.accessType,
            price: pricing.price
          });
        }
      };
    }
  }

  // --- Workspace Tab Switching ---
  function setupWorkspaceTabs() {
    const tabBtns = document.querySelectorAll('.workspace-tab-btn');
    tabBtns.forEach(btn => {
      btn.onclick = () => {
        const tab = btn.dataset.tab;
        switchWorkspaceTab(tab);
      };
    });
  }

  function scrollToWorkspaceTabsBar() {
    const tabsBarEl = document.querySelector('.workspace-tabs-bar');
    if (!tabsBarEl) return;

    const navEl = document.querySelector('.navbar');
    const navHeight = navEl ? navEl.getBoundingClientRect().height : (window.innerWidth <= 768 ? 64 : 72);
    const stickyOffset = Math.round(navHeight + 8);

    // Temporarily disable sticky positioning synchronously so getBoundingClientRect()
    // reports the true document-flow Y coordinate of .workspace-tabs-bar rather than its stuck viewport top
    const prevPosition = tabsBarEl.style.position;
    tabsBarEl.style.position = 'static';
    const currentScrollY = window.pageYOffset || document.documentElement.scrollTop || document.body.scrollTop || 0;
    const naturalTop = currentScrollY + tabsBarEl.getBoundingClientRect().top;
    tabsBarEl.style.position = prevPosition;

    const targetScroll = Math.max(0, Math.round(naturalTop - stickyOffset));
    try {
      window.scrollTo({ top: targetScroll, left: 0, behavior: 'smooth' });
    } catch (_) {
      window.scrollTo(0, targetScroll);
    }
  }

  function switchWorkspaceTab(tabName, opts = {}) {
    if (window.LinguaBackend && typeof window.LinguaBackend.closeVideoFullscreen === 'function') {
      try { window.LinguaBackend.closeVideoFullscreen(); } catch (_) {}
    }
    if (tabName === 'exercises') tabName = 'listening';
    if (tabName === 'pronunciation') tabName = 'speaking';
    if (tabName === 'video' && activeLesson && getLessonAccessTier(activeLesson) !== 'full') {
      tabName = 'listening';
    }
    if (tabName === 'bonus' && activeLesson && getLessonBonusItems(activeLesson).all.length === 0) {
      tabName = 'speaking';
    }
    if (activeLesson && !isLessonTabLockBypassed()) {
      const gating = computeLessonTabProgressState(activeLesson);
      const ordered = gating.orderedTabs;
      const targetIdx = ordered.indexOf(tabName);
      const highestIdx = Math.max(0, ordered.indexOf(gating.highestUnlockedTab));
      if (targetIdx > highestIdx) {
        const blockerTab = ordered[highestIdx];
        const blockerLabel = WORKSPACE_TAB_LABELS[blockerTab] || blockerTab;
        const targetLabel = WORKSPACE_TAB_LABELS[tabName] || tabName;
        if (!opts?.silentLock && window.LinguaAuthUI && typeof window.LinguaAuthUI.showToast === 'function') {
          window.LinguaAuthUI.showToast(
            `Complete "${blockerLabel}" and click Continue first to unlock "${targetLabel}".`,
            'error'
          );
        }
        return;
      }
    }
    activeWorkspaceTab = tabName;
    if (activeLesson && !opts?.skipSave) {
      saveUserLearningState(
        {
          lastLessonId: activeLesson.id,
          lastLessonTab: tabName,
          lastLessonVideoIndex: activeLessonVideoIndex
        },
        { immediate: true, silent: true }
      );
    }

    // Pause video player or iframe embed if user leaves the Video tab
    if (tabName !== 'video') {
      pauseWorkspaceVideo();
    }

    // Pause bonus videos and close image lightbox if user leaves the Bonus tab
    if (tabName !== 'bonus') {
      pauseBonusVideos();
      closeBonusImageLightbox();
    }

    // Stop active speech recognition / audio recording if user leaves speaking tab
    if (tabName !== 'speaking') {
      stopPronunciationRecording();
      stopActiveSpeakSentenceRecorder({ cancel: true });
    }

    // Cancel pending stroke auto-advance or stroke animation when leaving writing tab
    if (tabName !== 'writing') {
      clearWritingAutoAdvanceTimer();
      if (typeof isStrokeAnimating !== 'undefined' && isStrokeAnimating) {
        stopStrokeAnimation();
      }
    }

    const tabsBarEl = document.querySelector('.workspace-tabs-bar');
    document.querySelectorAll('.workspace-tab-btn').forEach(b => {
      const isActive = b.dataset.tab === tabName && !b.disabled;
      b.classList.toggle('active', isActive);
      b.setAttribute('aria-selected', isActive ? 'true' : 'false');
      if (isActive && tabsBarEl && tabsBarEl.scrollWidth > tabsBarEl.clientWidth) {
        try {
          const targetLeft = Math.max(0, b.offsetLeft - (tabsBarEl.clientWidth / 2) + (b.clientWidth / 2));
          tabsBarEl.scrollTo({ left: targetLeft, behavior: 'smooth' });
        } catch (_) {}
      }
    });

    document.querySelectorAll('.workspace-panel').forEach(p => {
      const blockedVideo = p.id === 'panel-video' && activeLesson && getLessonAccessTier(activeLesson) !== 'full';
      const blockedBonus = p.id === 'panel-bonus' && activeLesson && getLessonBonusItems(activeLesson).all.length === 0;
      const shouldShow = p.id === `panel-${tabName}` && !blockedVideo && !blockedBonus;
      p.classList.toggle('active', shouldShow);
    });

    if (tabName === 'video') {
      const vid = document.getElementById('workspaceVideoPlayer');
      if (vid) activateDeferredVideoElement(vid, 'metadata');
    }

    // If writing tab is opened, initialize canvas and writing section synchronously before scrolling
    if (tabName === 'writing' && activeLesson) {
      renderWritingSection(activeLesson);
    }

    // If speaking tab is opened, render and initialize speaking / pronunciation workspace synchronously before scrolling
    if (tabName === 'speaking' && activeLesson) {
      renderPronunciationSection(activeLesson);
    }

    // If bonus tab is opened, render (if needed) and activate Bonus videos synchronously before scrolling
    if (tabName === 'bonus' && activeLesson) {
      const bonusPanel = document.getElementById('panel-bonus');
      if (!bonusPanel || bonusPanel.dataset.renderedLessonId !== String(activeLesson.id || '')) {
        renderBonusSection(activeLesson);
      }
      activateBonusTabVideos();
    }

    if (activeLesson) {
      refreshWorkspaceTabGatingUI(activeLesson);
    }

    // Scroll to the workspace tabs bar (Video, Listening, Reading, Writing, Speaking, Bonus sub-menu) right below top navbar
    scrollToWorkspaceTabsBar();
    if (typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => {
        scrollToWorkspaceTabsBar();
      });
    }
  }

  // --- SECTION 1: VIDEO LESSON ---
  function getLessonVideoItems(lesson) {
    if (!lesson || typeof lesson !== 'object') return [];
    const fallbackTitle = String(lesson.title || lesson.chineseTitle || 'Lesson Video').trim();
    const fallbackUrl = String(lesson.videoUrl || lesson.video_url || lesson.video || '').trim();
    let items = [];
    if (window.LinguaBackend && typeof window.LinguaBackend.parseLessonVideoItems === 'function') {
      items = window.LinguaBackend.parseLessonVideoItems(lesson, fallbackUrl, fallbackTitle, lesson.id);
    } else {
      const rawJson = String(lesson.videosJson || lesson.videos_json || '').trim();
      if (rawJson) {
        try {
          const arr = JSON.parse(rawJson);
          if (Array.isArray(arr)) {
            items = arr
              .filter((x) => x && typeof x === 'object' && String(x.url || x.videoUrl || '').trim())
              .slice(0, 5)
              .map((x, idx) => ({
                order: Number(x.order) || idx + 1,
                title: String(x.title || '').trim() || (idx === 0 ? fallbackTitle : `Part ${idx + 1}`),
                url: String(x.url || x.videoUrl || '').trim()
              }))
              .sort((a, b) => a.order - b.order);
          }
        } catch (_) {}
      }
      if (!items.length && fallbackUrl) {
        items = [{ order: 1, title: fallbackTitle, url: fallbackUrl }];
      }
    }
    if (!items.length) {
      return [
        {
          order: 1,
          title: fallbackTitle,
          url: 'assets/video/hsk01-ppt-01_04-mx4by40v-g1fo.mp4'
        }
      ];
    }
    return items.slice(0, 5);
  }

  function renderVideoSection(lesson, videoIndexOverride) {
    const panel = document.getElementById('panel-video');
    if (!panel) return;

    if (getLessonAccessTier(lesson) !== 'full') {
      pauseWorkspaceVideo();
      panel.innerHTML = '';
      panel.classList.remove('active');
      panel.style.display = 'none';
      return;
    }
    panel.style.display = '';

    const videoItems = getLessonVideoItems(lesson);
    const hasMultipleVideos = videoItems.length >= 2;
    if (typeof videoIndexOverride === 'number' && Number.isFinite(videoIndexOverride)) {
      activeLessonVideoIndex = Math.max(0, Math.min(videoItems.length - 1, Math.round(videoIndexOverride)));
    } else {
      activeLessonVideoIndex = Math.max(0, Math.min(videoItems.length - 1, activeLessonVideoIndex));
    }

    const currentVideoItem = videoItems[activeLessonVideoIndex] || videoItems[0];
    const activeVideoTitle = String(currentVideoItem?.title || lesson.title || lesson.chineseTitle || 'Lesson Video').trim();
    const resolvedRawVideo = String(currentVideoItem?.url || '').trim() || 'assets/video/hsk01-ppt-01_04-mx4by40v-g1fo.mp4';
    const videoSource = parseLessonVideoSource(resolvedRawVideo);
    const isEmbed = Boolean(videoSource.isEmbed && videoSource.embedUrl);
    const videoUrl = isEmbed
      ? videoSource.embedUrl
      : videoSource.isExternal && videoSource.streamUrl
      ? videoSource.streamUrl
      : backendAssetUrl(resolvedRawVideo);
    const mediaFallbackRaw = !isEmbed && videoSource.isExternal && videoSource.streamUrl ? videoSource.streamUrl : resolvedRawVideo;

    const rawPoster = String(lesson.posterUrl || lesson.poster_url || lesson.poster || '').trim();
    const poster = rawPoster
      ? backendAssetUrl(rawPoster)
      : videoSource.thumbnailUrl || backendAssetUrl('assets/images/hsk02-ppt-01-cover-mx3ni0xj-lo14.jpg');
    const fallbackLessonSvg = `data:image/svg+xml;utf8,${encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450" width="100%" height="100%"><defs><linearGradient id="lg" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#fff7ed"/><stop offset="100%" stop-color="#fed7aa"/></linearGradient></defs><rect width="800" height="450" fill="url(#lg)"/><text x="400" y="210" font-family="'Noto Serif SC', serif" font-weight="700" font-size="44" fill="#9a3412" text-anchor="middle">${escapeHTML(lesson.chineseTitle || lesson.title || '汉语课程')}</text><text x="400" y="265" font-family="system-ui, sans-serif" font-size="22" fill="#ea580c" text-anchor="middle">${escapeHTML(activeVideoTitle || lesson.title || 'Mandarin Video Lesson')}</text></svg>`
    )}`;

    // Find vocabulary or story lines for this lesson
    const vocabItems = allVocabulary.filter(v => isSameLessonId(v.lessonId || v.lesson_id, lesson.id));

    const videoPreloadMode = activeWorkspaceTab === 'video' ? 'metadata' : 'none';
    const videoStageElHtml = isEmbed
      ? `<iframe
          id="workspaceVideoEmbed"
          class="workspace-video-embed"
          data-embed-src="${escapeHTML(videoSource.embedUrl)}"
          data-autoplay-embed-src="${escapeHTML(videoSource.autoplayEmbedUrl || videoSource.embedUrl)}"
          data-fs-title="${escapeHTML(activeVideoTitle)}"
          title="${escapeHTML(activeVideoTitle)}"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen"
          allowfullscreen
          referrerpolicy="strict-origin-when-cross-origin"
        ></iframe>`
      : `<video id="workspaceVideoPlayer" src="${escapeHTML(videoUrl)}" controls playsinline poster="${escapeHTML(poster)}" preload="${videoPreloadMode}">
          Your browser does not support the video tag.
        </video>
        <div class="lp-video-loading-overlay" aria-hidden="true">
          <div class="lp-video-spinner" role="progressbar" aria-label="Loading video"></div>
          <span class="lp-video-loading-pill">Loading video…</span>
        </div>`;

    const completedVideoCount = videoItems.reduce(
      (acc, _, idx) => acc + (getVideoWatchStatus(lesson.id, idx).status === 'complete' ? 1 : 0),
      0
    );
    const currentVideoWatchInfo = getVideoWatchStatus(lesson.id, activeLessonVideoIndex);
    const isCurrentVideoComplete = currentVideoWatchInfo.status === 'complete';

    const playlistSidebarHtml = hasMultipleVideos
      ? `
        <aside class="lesson-video-sidebar" aria-label="Lesson Video Playlist">
          <div class="lesson-video-sidebar-header">
            <span class="lesson-video-sidebar-kicker">Lesson Videos</span>
            <div class="lesson-video-sidebar-meta" id="lessonVideoSidebarMeta">${completedVideoCount} / ${videoItems.length} Completed · Part ${activeLessonVideoIndex + 1} of ${videoItems.length}</div>
          </div>
          <div class="lesson-video-menu" role="list">
            ${videoItems
              .map((vItem, idx) => {
                const isActive = idx === activeLessonVideoIndex;
                const watchInfo = getVideoWatchStatus(lesson.id, idx);
                const badgeSpec = getVideoStatusBadgeSpec(watchInfo.status);
                const statusClass = `status-${watchInfo.status.replace('_', '-')}`;
                return `
                  <button
                    type="button"
                    class="lesson-video-menu-btn ${isActive ? 'active' : ''} ${statusClass}"
                    data-lesson-video-idx="${idx}"
                    aria-current="${isActive ? 'true' : 'false'}"
                    title="${escapeHTML(vItem.title || `Part ${idx + 1}`)} (${badgeSpec.label})"
                  >
                    <span class="lesson-video-num">${watchInfo.status === 'complete' ? '✓' : String(idx + 1).padStart(2, '0')}</span>
                    <span class="lesson-video-menu-body">
                      <span class="lesson-video-title-text">${escapeHTML(vItem.title || `Part ${idx + 1}`)}</span>
                      <span class="lesson-video-status-badge ${badgeSpec.cls}">${badgeSpec.icon ? `${badgeSpec.icon} ` : ''}${badgeSpec.label}</span>
                    </span>
                  </button>
                `;
              })
              .join('')}
          </div>
        </aside>
      `
      : '';

    const activePartBarHtml = hasMultipleVideos
      ? `
        <div class="video-active-part-bar">
          <span class="video-active-part-index">${String(activeLessonVideoIndex + 1).padStart(2, '0')} / ${String(videoItems.length).padStart(2, '0')}</span>
          <h3 class="video-active-part-title">${escapeHTML(activeVideoTitle)}</h3>
        </div>
      `
      : '';

    const prevNextButtonsHtml = hasMultipleVideos
      ? `
        <button type="button" class="btn-video-control" id="btnPrevLessonVideo" ${activeLessonVideoIndex <= 0 ? 'disabled' : ''}>← Prev Video</button>
        <button type="button" class="btn-video-control" id="btnNextLessonVideo" ${activeLessonVideoIndex >= videoItems.length - 1 ? 'disabled' : ''}>Next Video →</button>
      `
      : '';

    const markWatchedButtonHtml = isEmbed
      ? `<button type="button" class="btn-video-control btn-video-mark-complete ${isCurrentVideoComplete ? 'is-complete' : ''}" id="btnMarkVideoWatched" aria-pressed="${isCurrentVideoComplete ? 'true' : 'false'}">${isCurrentVideoComplete ? '✓ Watched (Complete)' : '✓ Mark as Watched'}</button>`
      : '';

    const playerCardHtml = `
      <div class="video-player-card">
        ${activePartBarHtml}
        <div class="video-frame-wrap">
          ${videoStageElHtml}
          <div class="story-video-cover" id="lessonWorkspaceVideoCover" role="button" tabindex="0" aria-label="Play ${escapeHTML(activeVideoTitle)}">
            <img id="lessonWorkspaceVideoCoverImg" class="story-video-cover-img" src="${escapeHTML(poster)}" alt="${escapeHTML(activeVideoTitle)} cover" referrerpolicy="no-referrer">
            <div class="story-video-cover-scrim" aria-hidden="true"></div>
            <div class="story-video-cover-play">
              <span class="story-video-cover-play-btn" aria-hidden="true">▶</span>
              <span class="story-video-cover-label">Watch: ${escapeHTML(activeVideoTitle)}</span>
            </div>
          </div>
        </div>
        <div id="workspaceVideoStatusBanner" class="video-status-banner is-error" hidden></div>
        <div class="video-controls-toolbar">
          <div class="video-quick-buttons">
            ${prevNextButtonsHtml}
            <button type="button" class="btn-video-control" id="btnReplayVideo">↺ Replay</button>
            <button type="button" class="btn-video-control" id="btnTogglePlaybackSpeed" ${isEmbed ? 'hidden' : ''}>⚡ Speed: 1.0x</button>
            ${markWatchedButtonHtml}
            <button
              type="button"
              class="btn-video-control"
              id="btnFullscreenVideo"
              data-lp-video-fs
              data-lp-video-target="${isEmbed ? '#workspaceVideoEmbed' : '#workspaceVideoPlayer'}"
              data-lp-video-title="${escapeHTML(activeVideoTitle)}"
              aria-label="View Lesson Video Fullscreen"
            >⛶ Fullscreen</button>
          </div>
          <div class="video-quick-buttons">
            <button type="button" class="btn-video-control" id="btnNextToQuiz">Continue to Listening 🎧 →</button>
          </div>
        </div>
      </div>
    `;

    panel.innerHTML = `
      <div class="video-lesson-grid">
        ${
          hasMultipleVideos
            ? `<div class="video-playlist-layout">${playlistSidebarHtml}<div class="video-playlist-stage">${playerCardHtml}</div></div>`
            : playerCardHtml
        }

        <!-- Dialogue & Vocabulary Breakdown Card -->
        ${(() => {
          const heroFallbackAudio = String(lesson.fullAudio || lesson.full_audio || '').trim();
          const heroFallbackSpeak = String(lesson.chineseTitle || '').trim();
          const hasAnyVocabAudio = vocabItems.length
            ? vocabItems.some((item) => Boolean(String(item.audioUrl || item.audio || item.character || '').trim()))
            : Boolean(heroFallbackAudio || heroFallbackSpeak);
          return `
        <div class="transcript-card">
          <div class="transcript-header">
            <h4>📖 Core Dialogue &amp; Key Vocabulary (${vocabItems.length || 'Featured'})</h4>
            ${hasAnyVocabAudio ? `<span style="font-size: 0.85rem; color: #64748b;">Click 🔊 to listen</span>` : ''}
          </div>

          <div class="dialogue-lines-list">
            ${vocabItems.length ? vocabItems.map(item => {
              const itemAudio = String(item.audioUrl || item.audio || '').trim();
              const itemSpeak = String(item.character || '').trim();
              return `
              <div class="dialogue-line-item">
                <div class="dialogue-text-content">
                  <div class="dialogue-chinese">${escapeHTML(item.character)}</div>
                  <div class="dialogue-pinyin">${escapeHTML(item.pinyin)}</div>
                  <div class="dialogue-english">${escapeHTML(item.meaning)}</div>
                </div>
                ${itemAudio || itemSpeak ? `<button type="button" class="btn-speak-line" data-audio-url="${escapeHTML(itemAudio)}" data-speak-text="${escapeHTML(itemSpeak)}" title="Play audio">🔊</button>` : ''}
              </div>
            `;
            }).join('') : `
              <div class="dialogue-line-item">
                <div class="dialogue-text-content">
                  <div class="dialogue-chinese">${escapeHTML(lesson.chineseTitle || lesson.title)}</div>
                  <div class="dialogue-pinyin">${escapeHTML(lesson.pinyin || '')}</div>
                  <div class="dialogue-english">${escapeHTML(lesson.meaning || lesson.description)}</div>
                </div>
                ${heroFallbackAudio || heroFallbackSpeak ? `<button type="button" class="btn-speak-line" data-audio-url="${escapeHTML(heroFallbackAudio)}" data-speak-text="${escapeHTML(heroFallbackSpeak)}" title="Play audio">🔊</button>` : ''}
              </div>
            `}
          </div>
        </div>
          `;
        })()}

        <div class="video-bottom-nav-bar" style="display: flex; justify-content: flex-end; margin-top: 32px;">
          <button type="button" class="btn btn-primary btn-lg" id="btnBottomNextToExercises">
            Continue to Listening 🎧 →
          </button>
        </div>
      </div>
    `;

    panel.querySelectorAll('.btn-speak-line').forEach((btn) => {
      btn.onclick = () => {
        const audioUrl = btn.getAttribute('data-audio-url') || '';
        const speakTxt = btn.getAttribute('data-speak-text') || '';
        if (audioUrl || speakTxt) playUploadedAudioUrl(audioUrl, 1.0, null, speakTxt);
      };
    });

    const switchLessonVideo = (nextIdx) => {
      if (!hasMultipleVideos) return;
      const clamped = Math.max(0, Math.min(videoItems.length - 1, Math.round(Number(nextIdx) || 0)));
      if (clamped === activeLessonVideoIndex) return;
      pauseWorkspaceVideo();
      saveUserLearningState(
        {
          lastLessonId: lesson.id,
          lastLessonTab: 'video',
          lastLessonVideoIndex: clamped
        },
        { immediate: true, silent: true }
      );
      renderVideoSection(lesson, clamped);
    };

    if (hasMultipleVideos) {
      panel.querySelectorAll('[data-lesson-video-idx]').forEach((btn) => {
        btn.onclick = () => {
          switchLessonVideo(Number(btn.getAttribute('data-lesson-video-idx')));
        };
      });
      const prevVidBtn = document.getElementById('btnPrevLessonVideo');
      if (prevVidBtn) {
        prevVidBtn.onclick = () => switchLessonVideo(activeLessonVideoIndex - 1);
      }
      const nextVidBtn = document.getElementById('btnNextLessonVideo');
      if (nextVidBtn) {
        nextVidBtn.onclick = () => switchLessonVideo(activeLessonVideoIndex + 1);
      }
    }

    // Attach video cover & control listeners
    const video = document.getElementById('workspaceVideoPlayer');
    const embed = document.getElementById('workspaceVideoEmbed');
    const cover = document.getElementById('lessonWorkspaceVideoCover');
    const coverImg = document.getElementById('lessonWorkspaceVideoCoverImg');
    const statusBanner = document.getElementById('workspaceVideoStatusBanner');

    if (coverImg) {
      let fallbackStep = 0;
      coverImg.onerror = () => {
        if (rawPoster && window.LinguaBackend && typeof window.LinguaBackend.tryNextMediaFallback === 'function') {
          if (window.LinguaBackend.tryNextMediaFallback(coverImg, rawPoster)) {
            return;
          }
        }
        if (fallbackStep === 0 && /\.(jpg|jpeg|png)$/i.test(coverImg.src)) {
          fallbackStep = 1;
          coverImg.src = coverImg.src.replace(/\.(jpg|jpeg|png)$/i, '.svg');
          return;
        }
        if (fallbackStep <= 1) {
          fallbackStep = 2;
          coverImg.src = 'assets/images/hsk02-ppt-01-cover-mx3ni0xj-lo14.jpg';
          return;
        }
        coverImg.onerror = null;
        coverImg.src = fallbackLessonSvg;
      };
    }

    const hideLessonCover = () => {
      if (cover) {
        cover.classList.add('is-hidden');
        cover.setAttribute('aria-hidden', 'true');
      }
    };

    const frameWrap = panel.querySelector('.video-frame-wrap');
    const setLessonBuffering = video && frameWrap ? attachVideoBufferingUi(video, frameWrap) : null;

    if (cover && (video || embed)) {
      const startPlay = () => {
        hideLessonCover();
        if (embed) {
          pauseOtherLessonVideos(embed);
          const nextSrc = embed.dataset.autoplayEmbedSrc || embed.dataset.embedSrc || '';
          if (nextSrc && embed.getAttribute('src') !== nextSrc) {
            embed.setAttribute('src', nextSrc);
          }
          recordLessonVideoProgress(lesson, activeLessonVideoIndex, 'in_progress', 10, { immediate: true });
          return;
        }
        video._lpUserInitiatedPlay = true;
        activateDeferredVideoElement(video, 'auto');
        if (setLessonBuffering && video.readyState < 2) {
          setLessonBuffering(true);
        }
        video.play().catch((err) => {
          const exhausted = video.dataset && video.dataset.lpMediaExhausted === '1';
          if (exhausted && setLessonBuffering) {
            setLessonBuffering(false);
          } else if (err && err.name === 'NotAllowedError' && setLessonBuffering) {
            setLessonBuffering(false);
          }
        });
      };
      cover.onclick = startPlay;
      cover.onkeydown = (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          startPlay();
        }
      };
    }

    const markWatchedBtn = document.getElementById('btnMarkVideoWatched');
    if (markWatchedBtn) {
      markWatchedBtn.onclick = () => {
        recordLessonVideoProgress(lesson, activeLessonVideoIndex, 'complete', 100, { immediate: true, force: true });
      };
    }

    if (video) {
      if (window.LinguaBackend && typeof window.LinguaBackend.resetMediaFallbackState === 'function') {
        window.LinguaBackend.resetMediaFallbackState(video);
      }
      if (window.LinguaBackend && typeof window.LinguaBackend.resolvePosterWithFallback === 'function' && rawPoster) {
        window.LinguaBackend.resolvePosterWithFallback(video, rawPoster, 'assets/images/hsk02-ppt-01-cover-mx3ni0xj-lo14.jpg');
      }
      const handleFinalVideoErr = () => {
        hideLessonCover();
        const mediaErrCode = video.error && video.error.code;
        const reasonHint =
          mediaErrCode === 3
            ? 'The video codec could not be decoded by this browser. Re-export as H.264/AAC MP4.'
            : videoSource.isExternal
            ? 'Confirm the external video link is publicly accessible and directly playable.'
            : 'Slow or blocked connection — retry below or continue with Listening, Reading, and Writing tabs.';
        if (video._lpResilience && typeof video._lpResilience.setError === 'function') {
          video._lpResilience.setError(`Video could not be loaded right now. ${reasonHint}`);
        } else if (setLessonBuffering) {
          setLessonBuffering(false);
        }
        if (statusBanner) {
          statusBanner.hidden = false;
          statusBanner.textContent = `Video could not be loaded (${resolvedRawVideo}). ${reasonHint}`;
        }
      };
      if (window.LinguaBackend && typeof window.LinguaBackend.attachMediaFallback === 'function') {
        window.LinguaBackend.attachMediaFallback(video, mediaFallbackRaw, {
          deferLoad: true,
          onFinalError: handleFinalVideoErr
        });
      } else {
        video.onerror = handleFinalVideoErr;
      }
      video.addEventListener('loadedmetadata', () => {
        if (statusBanner) {
          statusBanner.hidden = true;
          statusBanner.textContent = '';
        }
      });
      const trackedVideoIdx = activeLessonVideoIndex;
      const markStarted = () => {
        hideLessonCover();
        recordLessonVideoProgress(lesson, trackedVideoIdx, 'in_progress', 5, { immediate: true });
      };
      video.addEventListener('play', markStarted);
      video.addEventListener('playing', hideLessonCover);
      video.addEventListener('timeupdate', () => {
        const dur = Number(video.duration);
        const cur = Number(video.currentTime);
        if (!Number.isFinite(dur) || dur <= 0 || !Number.isFinite(cur)) return;
        const ratio = cur / dur;
        const pct = Math.min(100, Math.round(ratio * 100));
        if (ratio >= 0.9) {
          recordLessonVideoProgress(lesson, trackedVideoIdx, 'complete', Math.max(90, pct), { immediate: true });
        } else if (cur >= 1) {
          recordLessonVideoProgress(lesson, trackedVideoIdx, 'in_progress', Math.max(5, pct));
        }
      });
      video.addEventListener('ended', () => {
        recordLessonVideoProgress(lesson, trackedVideoIdx, 'complete', 100, { immediate: true });
      });
    }

    const replayBtn = document.getElementById('btnReplayVideo');
    if (replayBtn && (video || embed)) {
      replayBtn.onclick = () => {
        hideLessonCover();
        if (embed) {
          pauseOtherLessonVideos(embed);
          const replaySrc = embed.dataset.autoplayEmbedSrc || embed.dataset.embedSrc || '';
          embed.removeAttribute('src');
          if (replaySrc) {
            embed.setAttribute('src', replaySrc);
          }
          recordLessonVideoProgress(lesson, activeLessonVideoIndex, 'in_progress', 10, { immediate: true });
          return;
        }
        video._lpUserInitiatedPlay = true;
        activateDeferredVideoElement(video, 'auto');
        if (setLessonBuffering && video.readyState < 3) {
          setLessonBuffering(true);
        }
        video.currentTime = 0;
        video.play().catch(() => {
          if (setLessonBuffering) setLessonBuffering(false);
        });
      };
    }

    const speedBtn = document.getElementById('btnTogglePlaybackSpeed');
    let speedIndex = 1;
    const speeds = [0.75, 1.0, 1.25];
    if (speedBtn && video) {
      speedBtn.onclick = () => {
        speedIndex = (speedIndex + 1) % speeds.length;
        const newSpeed = speeds[speedIndex];
        video.playbackRate = newSpeed;
        speedBtn.textContent = `⚡ Speed: ${newSpeed}x`;
      };
    }

    const nextQuizBtn = document.getElementById('btnNextToQuiz');
    if (nextQuizBtn) {
      nextQuizBtn.onclick = () => handleWorkspaceNextTabClick('video', 'listening');
    }

    const bottomNextQuizBtn = document.getElementById('btnBottomNextToExercises');
    if (bottomNextQuizBtn) {
      bottomNextQuizBtn.onclick = () => handleWorkspaceNextTabClick('video', 'listening');
    }
    refreshWorkspaceTabGatingUI(lesson);
  }

  function firstNonEmptyVal(...vals) {
    for (let i = 0; i < vals.length; i++) {
      const v = vals[i];
      if (v === undefined || v === null) continue;
      const s = String(v).trim();
      if (s !== '') return s;
    }
    return '';
  }

  function normalizeLessonExercises(lesson, rawList) {
    return (Array.isArray(rawList) ? rawList : [])
      .map((raw, idx) => {
        const type = (firstNonEmptyVal(raw.type, raw.Type) || 'multiple-choice').toLowerCase();
        const isTextOnly = isTextOnlyExerciseType(type);
        const isGrouped = isGroupedExerciseType(type);
        return {
          _idx: idx,
          lessonId: firstNonEmptyVal(raw.lessonId, raw.lesson_id, raw.LessonId, raw['Lesson ID'], lesson && lesson.id),
          order: Number(raw.order || raw.order_num || raw.Order) || idx + 1,
          type,
          groupId: isGrouped ? firstNonEmptyVal(raw.groupId, raw.group_id, raw.GroupId) : '',
          groupTitle: isGrouped ? firstNonEmptyVal(raw.groupTitle, raw.group_title, raw.GroupTitle) : '',
          pinyin: firstNonEmptyVal(raw.pinyin, raw.Pinyin, raw.pinyinHint, raw.pinyin_hint),
          question: firstNonEmptyVal(raw.question, raw.Question),
          imageUrl: firstNonEmptyVal(raw.imageUrl, raw.image_url, raw.ImageUrl, raw['Image URL'], raw.questionImage, raw.question_image),
          videoUrl: firstNonEmptyVal(raw.videoUrl, raw.video_url, raw.VideoUrl, raw.video),
          audioUrl: firstNonEmptyVal(raw.audioUrl, raw.audio_url, raw.AudioUrl, raw.audio),
          audioText: firstNonEmptyVal(
            raw.audioText,
            raw.audio_text,
            raw.AudioText,
            raw.listeningSentence,
            raw.listening_sentence,
            raw.audioSentence,
            raw['Audio Sentence'],
            raw['Listening Sentence']
          ),
          optionA: firstNonEmptyVal(raw.optionA, raw.OptionA, raw['Option A'], raw.option_a),
          optionB: firstNonEmptyVal(raw.optionB, raw.OptionB, raw['Option B'], raw.option_b),
          optionC: firstNonEmptyVal(raw.optionC, raw.OptionC, raw['Option C'], raw.option_c),
          optionD: firstNonEmptyVal(raw.optionD, raw.OptionD, raw['Option D'], raw.option_d),
          optionE: firstNonEmptyVal(raw.optionE, raw.OptionE, raw['Option E'], raw.option_e),
          optionAImage: isTextOnly ? '' : firstNonEmptyVal(raw.optionAImage, raw.OptionAImage, raw['Option A Image'], raw.option_a_image),
          optionBImage: isTextOnly ? '' : firstNonEmptyVal(raw.optionBImage, raw.OptionBImage, raw['Option B Image'], raw.option_b_image),
          optionCImage: isTextOnly ? '' : firstNonEmptyVal(raw.optionCImage, raw.OptionCImage, raw['Option C Image'], raw.option_c_image),
          optionDImage: isTextOnly ? '' : firstNonEmptyVal(raw.optionDImage, raw.OptionDImage, raw['Option D Image'], raw.option_d_image),
          optionEImage: isTextOnly ? '' : firstNonEmptyVal(raw.optionEImage, raw.OptionEImage, raw['Option E Image'], raw.option_e_image),
          answer: firstNonEmptyVal(raw.answer, raw.Answer, raw.correct, raw.correctAnswer),
          explanation: firstNonEmptyVal(raw.explanation, raw.Explanation),
          id: firstNonEmptyVal(raw.id, raw.extraId),
          isExtra: Boolean(raw.isExtra),
          exerciseSource: raw.isExtra ? 'extra' : 'standard',
          extraId: firstNonEmptyVal(raw.extraId, raw.isExtra ? raw.id : ''),
          isOpenAnswer: Boolean(raw.isOpenAnswer),
          maxPoints: Number(raw.maxPoints) > 0 ? Number(raw.maxPoints) : 1,
          rubricHint: firstNonEmptyVal(raw.rubricHint),
          createdByName: firstNonEmptyVal(raw.createdByName)
        };
      })
      .sort((a, b) => (a.order - b.order) || (a._idx - b._idx));
  }

  function isListeningExerciseType(typeVal) {
    const t = String(typeVal || '').trim().toLowerCase();
    return t === 'listening' || t === 'listening-shared-image' || t === 'listening-image-choice';
  }

  // --- SECTION 2 & 3: LISTENING & READING PRACTICE ---
  function renderListeningSection(lesson) {
    const lessonEx = allExercises.filter(ex => isSameLessonId(ex.lessonId || ex.lesson_id, lesson.id));
    const listeningEx = lessonEx.filter(ex => isListeningExerciseType(ex.type));
    const extraListeningAll = getBatchExtraForSkill(lesson, 'listening');
    const extraListeningQuiz = extraListeningAll.filter((it) => !isExtraOpenAnswerItem(it)).map(mapExtraExerciseToNormalized);
    const extraListeningOpen = extraListeningAll.filter(isExtraOpenAnswerItem);

    renderQuizSectionIntoPanel({
      panelId: 'panel-listening',
      sectionKey: 'listening',
      heading: '🎧 Listening Comprehension Practice',
      resetBtnId: 'btnResetListeningQuiz',
      nextBtnId: 'btnNextToReading',
      nextBtnLabel: 'Continue to Reading 📖 →',
      nextTab: 'reading',
      exercisesList: normalizeLessonExercises(lesson, listeningEx.concat(extraListeningQuiz)),
      extraOpenItems: extraListeningOpen,
      lesson
    });
  }

  function renderReadingSection(lesson) {
    const lessonEx = allExercises.filter(ex => isSameLessonId(ex.lessonId || ex.lesson_id, lesson.id));
    const readingEx = lessonEx.filter(ex => {
      const t = String(ex.type || '').trim().toLowerCase();
      return (
        !isListeningExerciseType(t) &&
        t !== 'pinyin-write' &&
        t !== 'write-hanzi' &&
        t !== 'component-match' &&
        t !== 'sentence-translate' &&
        t !== 'question-from-answer' &&
        t !== 'describe-picture' &&
        t !== 'speak-make-sentence'
      );
    });
    const extraReadingAll = getBatchExtraForSkill(lesson, 'reading');
    const extraReadingQuiz = extraReadingAll.filter((it) => !isExtraOpenAnswerItem(it)).map(mapExtraExerciseToNormalized);
    const extraReadingOpen = extraReadingAll.filter(isExtraOpenAnswerItem);

    renderQuizSectionIntoPanel({
      panelId: 'panel-reading',
      sectionKey: 'reading',
      heading: '📖 Reading & Character Exercises',
      resetBtnId: 'btnResetReadingQuiz',
      nextBtnId: 'btnNextToWriting',
      nextBtnLabel: 'Continue to Writing 🖌️ →',
      nextTab: 'writing',
      exercisesList: normalizeLessonExercises(lesson, readingEx.concat(extraReadingQuiz)),
      extraOpenItems: extraReadingOpen,
      lesson
    });
  }

  function renderQuizSectionIntoPanel({
    panelId,
    sectionKey,
    heading,
    groupKicker = '',
    embeddedInUnifiedPage = false,
    resetBtnId,
    nextBtnId,
    nextBtnLabel,
    nextTab,
    exercisesList,
    extraOpenItems = [],
    lesson
  }) {
    const panel = document.getElementById(panelId);
    if (!panel) return;

    if (!exerciseAnswersState[sectionKey] || typeof exerciseAnswersState[sectionKey] !== 'object') {
      exerciseAnswersState[sectionKey] = {};
    }

    const mediaFbGuard = "if(window.LinguaBackend && window.LinguaBackend.tryNextMediaFallback && window.LinguaBackend.tryNextMediaFallback(this, this.getAttribute('data-lp-media-raw') || '')) return;";

    const buildExerciseVideoHTML = (ex) => {
      const rawVid = String(ex.videoUrl || ex.video_url || '').trim();
      if (!rawVid) return '';
      const parsedVid =
        window.LinguaBackend && typeof window.LinguaBackend.parseExternalVideoSource === 'function'
          ? window.LinguaBackend.parseExternalVideoSource(rawVid)
          : { isEmbed: false, isExternal: false, streamUrl: '', embedUrl: '' };
      if (parsedVid && parsedVid.isEmbed && parsedVid.embedUrl) {
        return `
          <div class="quiz-video-wrap" style="margin:10px 0 12px; border-radius:12px; overflow:hidden; background:#0f172a; border:1px solid #e2e8f0;">
            <iframe
              src="${escapeHTML(parsedVid.embedUrl)}"
              title="Exercise Video"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
              allowfullscreen
              loading="lazy"
              referrerpolicy="strict-origin-when-cross-origin"
              data-fs-title="Exercise Video"
              style="display:block; width:100%; aspect-ratio:16/9; max-height:360px; border:0; background:#000000;"
            ></iframe>
            <div class="lp-video-fs-inline-bar">
              <button type="button" class="lp-video-fs-inline-btn" data-lp-video-fs data-lp-video-title="Exercise Video" aria-label="View Exercise Video Fullscreen">⛶ Fullscreen</button>
            </div>
          </div>
        `;
      }
      const vidSrc =
        parsedVid && parsedVid.isExternal && parsedVid.streamUrl ? parsedVid.streamUrl : backendAssetUrl(rawVid);
      return `
        <div class="quiz-video-wrap" style="margin:10px 0 12px; border-radius:12px; overflow:hidden; background:#0f172a; border:1px solid #e2e8f0;">
          <video
            src="${escapeHTML(vidSrc)}"
            data-lp-media-raw="${escapeHTML(rawVid)}"
            controls
            playsinline
            preload="none"
            data-fs-title="Exercise Video"
            style="display:block; width:100%; max-height:360px; background:#0f172a;"
            onerror="${mediaFbGuard}"
          ></video>
          <div class="lp-video-fs-inline-bar">
            <button type="button" class="lp-video-fs-inline-btn" data-lp-video-fs data-lp-video-title="Exercise Video" aria-label="View Exercise Video Fullscreen">⛶ Fullscreen</button>
          </div>
        </div>
      `;
    };

    const buildExerciseAudioHTML = (ex, qNum = '') => {
      const isListeningSection = sectionKey === 'listening';
      const exTypeNorm = String(ex.type || '').trim().toLowerCase();
      const isFillType =
        exTypeNorm === 'fill-blank' || exTypeNorm === 'pinyin-write' || exTypeNorm === 'write-hanzi';
      const audioSrc = ex.audioUrl ? backendAssetUrl(ex.audioUrl) : '';
      const audioSentence = isFillType ? '' : String(ex.audioText || '').trim();
      const isListening = isListeningExerciseType(ex.type);
      const fallbackChinese = !isFillType && /[\u4e00-\u9fa5]/.test(ex.question || '') ? ex.question : '';
      const spokenSentence = audioSentence || fallbackChinese;
      const domId = `${sectionKey}-${qNum}`;

      // Non-Listening tabs: render HTML5 audio player when static audioUrl is set, or speech fallback when audioText was cleared awaiting generation
      if (!isListeningSection) {
        if (audioSrc) {
          return `
            <div class="quiz-audio-bar">
              <audio src="${escapeHTML(audioSrc)}" data-tts-text="${escapeHTML(audioSentence || spokenSentence || '')}" controls preload="metadata" class="quiz-audio-player" id="quizAudioPlayer-${domId}" onerror="${mediaFbGuard}"></audio>
            </div>
          `;
        }
        if (audioSentence) {
          return `
            <div class="quiz-audio-bar">
              <button type="button" class="quiz-tts-btn" data-speak-text="${escapeHTML(audioSentence)}">🔊 Listen</button>
            </div>
          `;
        }
        return '';
      }

      if (!audioSrc && !spokenSentence) return '';

      if (audioSrc) {
        return `
          <div class="quiz-listening-card" id="quizListenBox-${domId}">
            <audio src="${escapeHTML(audioSrc)}" data-tts-text="${escapeHTML(audioSentence || spokenSentence || '')}" controls preload="metadata" class="quiz-audio-player" id="quizAudioPlayer-${domId}" onerror="${mediaFbGuard}"></audio>
            ${
              audioSentence
                ? `<div class="quiz-listening-controls" style="margin-top:8px;">
                     <button type="button" class="quiz-transcript-toggle" data-toggle-transcript="${domId}">👁 Show Sentence</button>
                   </div>
                   <div class="quiz-listening-transcript" id="quizTranscript-${domId}" hidden>
                     <span class="quiz-transcript-kicker">Audio Sentence:</span>
                     <span class="chinese-kaiti" style="font-family: 'KaiTi', 'STKaiti', '楷体', 'Kaiti SC', 'Ma Shan Zheng', serif;">${escapeHTML(audioSentence)}</span>
                   </div>`
                : ''
            }
          </div>
        `;
      }

      if (isListening || audioSentence) {
        return `
          <div class="quiz-listening-card" id="quizListenBox-${domId}">
            <div class="quiz-listening-controls">
              ${
                spokenSentence
                  ? `
                <button
                  type="button"
                  class="quiz-listening-play-btn"
                  data-listen-play="${domId}"
                  data-audio-url=""
                  data-speak-text="${escapeHTML(spokenSentence)}"
                  data-rate="0.85"
                >
                  🔊 Play Listening Audio
                </button>
                <button
                  type="button"
                  class="quiz-tts-btn quiz-listening-slow-btn"
                  data-listen-play="${domId}"
                  data-audio-url=""
                  data-speak-text="${escapeHTML(spokenSentence)}"
                  data-rate="0.62"
                  title="Listen slowly"
                >
                  🐢 Slow
                </button>
              `
                  : ''
              }
              ${
                audioSentence
                  ? `<button type="button" class="quiz-transcript-toggle" data-toggle-transcript="${domId}">👁 Show Sentence</button>`
                  : ''
              }
            </div>
            ${
              audioSentence
                ? `<div class="quiz-listening-transcript" id="quizTranscript-${domId}" hidden>
                     <span class="quiz-transcript-kicker">Audio Sentence:</span>
                     <span class="chinese-kaiti" style="font-family: 'KaiTi', 'STKaiti', '楷体', 'Kaiti SC', 'Ma Shan Zheng', serif;">${escapeHTML(audioSentence)}</span>
                   </div>`
                : ''
            }
          </div>
        `;
      }

      return `
        <div class="quiz-audio-bar">
          ${
            spokenSentence
              ? `<button type="button" class="quiz-tts-btn" data-speak-text="${escapeHTML(spokenSentence)}">🔊 Listen</button>`
              : ''
          }
        </div>
      `;
    };

    const FILL_BLANK_TOKEN_RE = /(\(\s*\)|（\s*）|\[\s*(?:blank)?\s*\]|_{2,}|＿{2,})/gi;

    const formatBlankQuestionHTML = (text, pinyinHint = '') => {
      const escaped = wrapChineseInKaiti(escapeHTML(String(text || '')));
      const shortCue = pinyinHint && String(pinyinHint).trim().length <= 24 ? String(pinyinHint).trim() : '';
      const blankMarkup = `<span class="quiz-inline-blank" style="padding:2px 8px; background:#fef3c7; border:1px solid #f59e0b; border-radius:6px; color:#b45309; font-weight:700;">${shortCue ? `(${escapeHTML(shortCue)})` : '&nbsp;&nbsp;&nbsp;&nbsp;'}</span>`;
      return escaped.replace(FILL_BLANK_TOKEN_RE, blankMarkup);
    };

    const splitHintPerBlank = (hintRaw, count) => {
      const clean = String(hintRaw || '').trim();
      if (!clean) return [];
      if (count <= 1) return [clean];
      if (clean.includes(';;')) return clean.split(';;').map((s) => s.trim());
      if (/[;；]/.test(clean)) return clean.split(/[;；]/).map((s) => s.trim());
      return [clean];
    };

    const isChineseLesson = getLessonSubject(lesson) === 'chinese';

    const buildInteractiveBlankSentenceHTML = ({ text, pinyinHint, domId, qNum, answer, explanation }) => {
      const rawText = String(text || '');
      const matches = rawText.match(FILL_BLANK_TOKEN_RE);
      const blankCount = matches ? matches.length : 0;
      if (blankCount === 0) {
        return {
          html: wrapChineseInKaiti(escapeHTML(rawText)),
          blankCount: 0
        };
      }
      const perBlankHints = splitHintPerBlank(pinyinHint, blankCount);
      const parts = rawText.split(FILL_BLANK_TOKEN_RE);
      let blankIdx = 0;
      const out = [];
      for (let i = 0; i < parts.length; i++) {
        const seg = parts[i];
        if (!seg) continue;
        if (i % 2 === 1) {
          const bIdx = blankIdx++;
          const hint = String(perBlankHints[bIdx] || '').trim();
          const hasHint = Boolean(hint && hint.length <= 42);
          const ph = hasHint ? hint : isChineseLesson ? '输入汉字' : 'Type answer';
          const inputClasses = [
            'quiz-inline-blank-input',
            isChineseLesson ? 'chinese-kaiti' : 'is-latin-blank',
            hasHint ? 'has-blank-hint' : ''
          ]
            .filter(Boolean)
            .join(' ');
          const dynamicWidthStyle =
            !isChineseLesson || (hasHint && hint.length > 7)
              ? `style="width:${Math.min(260, Math.max(96, ph.length * 11 + 34))}px;" `
              : '';
          out.push(
            `<span class="quiz-inline-input-wrap">` +
              `<input type="text" class="${inputClasses}" ` +
              dynamicWidthStyle +
              `id="quizFillInput-${domId}-${bIdx}" ` +
              `data-question-index="${qNum}" ` +
              `data-blank-index="${bIdx}" ` +
              `data-total-blanks="${blankCount}" ` +
              `data-answer="${escapeHTML(answer || '')}" ` +
              `data-explanation="${escapeHTML(explanation || '')}" ` +
              `placeholder="${escapeHTML(ph)}" ` +
              `title="${escapeHTML(hasHint ? `Hint: ${hint}` : `Blank ${bIdx + 1}`)}" ` +
              `aria-label="${escapeHTML(hasHint ? `Blank ${bIdx + 1} for Question ${qNum}, hint: ${hint}` : `Blank ${bIdx + 1} for Question ${qNum}`)}" ` +
              `autocomplete="off" />` +
              `<span class="quiz-inline-blank-mark" id="quizBlankMark-${domId}-${bIdx}" aria-hidden="true"></span>` +
              `</span>`
          );
        } else {
          out.push(wrapChineseInKaiti(escapeHTML(seg)));
        }
      }
      return {
        html: out.join(''),
        blankCount
      };
    };

    const getExerciseSlots = (ex) => {
      const textOnly = isTextOnlyExerciseType(ex.type);
      return ['A', 'B', 'C', 'D', 'E']
        .map((letter) => ({
          letter,
          text: ex[`option${letter}`] || '',
          image: textOnly ? '' : (ex[`option${letter}Image`] || '')
        }))
        .filter((slot) => slot.text || slot.image);
    };

    const normalizeSharedImageFileSig = (url) => {
      const s = String(url || '').trim();
      if (!s) return '';
      const file = s.split('?')[0].split('/').pop() || s;
      return file.replace(/-[a-z0-9]{6,10}-[a-z0-9]{4}(?=\.[a-z0-9]+$)/i, '').toLowerCase();
    };
    const getSharedImageSig = (ex) => {
      return ['A', 'B', 'C', 'D', 'E']
        .map((L) => normalizeSharedImageFileSig(ex[`option${L}Image`]))
        .filter(Boolean)
        .join('|');
    };

    // Build render blocks, partitioning strictly between image banks and text-only banks so text banks never combine with image banks above them
    const renderBlocks = [];
    const seenSharedGroups = new Map();
    exercisesList.forEach((ex, idx) => {
      const qNum = idx + 1;
      const isSharedMatch =
        ex.type === 'shared-image-match' ||
        ex.type === 'shared-text-match' ||
        ex.type === 'listening-shared-image';
      if (isSharedMatch) {
        const isListeningShared = ex.type === 'listening-shared-image';
        const imgSig = ex.type !== 'shared-text-match' ? getSharedImageSig(ex) : '';
        const isTextOnlyBank = ex.type === 'shared-text-match' || (!isListeningShared && !imgSig);
        const rawGroupId = (ex.groupId || (isListeningShared ? 'listen-part-1' : isTextOnlyBank ? 'text-bank' : 'default-group')).toLowerCase();
        const kindPrefix = isListeningShared ? 'listen' : isTextOnlyBank ? 'text' : 'img';
        const gKey = `${kindPrefix}::${rawGroupId}`;
        let groupObj = seenSharedGroups.get(gKey);
        if (!groupObj && imgSig) {
          const prevBlock = renderBlocks[renderBlocks.length - 1];
          if (
            prevBlock &&
            prevBlock.kind === 'shared-match' &&
            Boolean(prevBlock.isListeningShared) === isListeningShared &&
            !prevBlock.isTextOnlyBank &&
            prevBlock.imgSig &&
            prevBlock.imgSig === imgSig
          ) {
            groupObj = prevBlock;
            seenSharedGroups.set(gKey, groupObj);
          }
        }
        if (!groupObj) {
          groupObj = {
            kind: 'shared-match',
            isListeningShared,
            isTextOnlyBank,
            groupId: ex.groupId || (isListeningShared ? 'Listening Part' : isTextOnlyBank ? 'Word Bank' : 'Part II'),
            groupTitle: ex.groupTitle || '',
            imgSig,
            sharedSlots: [],
            items: []
          };
          seenSharedGroups.set(gKey, groupObj);
          renderBlocks.push(groupObj);
        }
        if (!groupObj.groupTitle && ex.groupTitle) {
          groupObj.groupTitle = ex.groupTitle;
        }
        if (!groupObj.imgSig && imgSig) {
          groupObj.imgSig = imgSig;
        }
        const itemSlots = getExerciseSlots(ex).map((s) =>
          ex.type === 'shared-text-match' ? { ...s, image: '' } : s
        );
        if (!groupObj.sharedSlots.length) {
          groupObj.sharedSlots = itemSlots;
        } else {
          itemSlots.forEach((s) => {
            const existing = groupObj.sharedSlots.find((es) => es.letter === s.letter);
            if (!existing) {
              groupObj.sharedSlots.push(s);
            } else {
              if (!existing.image && s.image && !isTextOnlyBank) existing.image = s.image;
              if (!existing.text && s.text) existing.text = s.text;
            }
          });
        }
        groupObj.items.push({ ex, qNum });
      } else {
        const isFillEx =
          ex.type === 'fill-blank' || ex.type === 'pinyin-write' || ex.type === 'write-hanzi';
        const hasPicture = Boolean(String(ex.imageUrl || ex.image_url || '').trim());
        if (isFillEx && hasPicture) {
          const prevBlock = renderBlocks[renderBlocks.length - 1];
          if (prevBlock && prevBlock.kind === 'picture-fill-grid') {
            prevBlock.items.push({ ex, qNum });
          } else {
            renderBlocks.push({
              kind: 'picture-fill-grid',
              items: [{ ex, qNum }]
            });
          }
        } else {
          renderBlocks.push({
            kind: ex.type,
            ex,
            qNum
          });
        }
      }
    });

    const openSkillKey = sectionKey === 'listening' ? 'listening' : String(sectionKey || '').startsWith('writing') ? 'writing' : 'reading';
    const openCardsHtml = Array.isArray(extraOpenItems) && extraOpenItems.length
      ? extraOpenItems.map((it, idx) => buildExtraOpenAnswerCardHTML(it, openSkillKey, idx, mediaFbGuard)).join('')
      : '';

    if (exercisesList.length === 0 && !openCardsHtml) {
      const emptyIcon = sectionKey === 'listening' ? '🎧' : '📖';
      const emptyTitle =
        sectionKey === 'listening'
          ? 'No Listening Exercises Yet'
          : 'No Reading Exercises Yet';
      const emptyDesc =
        sectionKey === 'listening'
          ? 'There are currently no listening exercises added for this lesson. Continue to the next section to keep practicing.'
          : 'There are currently no reading exercises added for this lesson. Continue to the next section to keep practicing.';
      panel.innerHTML = `
        <div class="exercises-workspace">
          <div class="quiz-header-bar">
            <div>
              <h3 style="margin: 0 0 4px; font-size: 1.3rem; font-weight: 800;">${escapeHTML(heading)}</h3>
              <span class="quiz-progress-counter">0 Questions</span>
            </div>
          </div>

          <div class="quiz-card-item" style="text-align:center; padding:44px 24px; background:#f8fafc; border:1px dashed #cbd5e1;">
            <div style="font-size:2.2rem; margin-bottom:10px;" aria-hidden="true">${emptyIcon}</div>
            <h4 style="margin:0 0 8px; font-size:1.12rem; font-weight:700; color:#1e293b;">${escapeHTML(emptyTitle)}</h4>
            <p style="margin:0 auto; max-width:460px; color:#64748b; font-size:0.95rem; line-height:1.6;">${escapeHTML(emptyDesc)}</p>
          </div>

          <div class="quiz-reset-bar">
            <button type="button" class="btn btn-primary" id="${escapeHTML(nextBtnId)}">${escapeHTML(nextBtnLabel)}</button>
          </div>
        </div>
      `;
      const nextBtnEmpty = document.getElementById(nextBtnId);
      if (nextBtnEmpty) {
        const fromTab = String(sectionKey || '').startsWith('writing') ? 'writing' : sectionKey;
        nextBtnEmpty.onclick = () => handleWorkspaceNextTabClick(fromTab, nextTab);
      }
      refreshWorkspaceTabGatingUI(lesson);
      return;
    }

    const openCount = Array.isArray(extraOpenItems) ? extraOpenItems.length : 0;
    const totalShown = exercisesList.length + openCount;
    const headerBarHtml = embeddedInUnifiedPage
      ? `
        <div class="lp-wg-section-head">
          <div class="lp-wg-section-head-main">
            ${groupKicker ? `<div class="lp-wg-section-kicker">${escapeHTML(groupKicker)}</div>` : ''}
            <h3 class="lp-wg-section-title">${escapeHTML(heading)}</h3>
            <span class="lp-wg-section-meta">${totalShown} ${totalShown === 1 ? 'Question' : 'Questions'}</span>
          </div>
          ${
            exercisesList.length > 0
              ? `<div class="quiz-score-badge" id="quizScoreBadge-${sectionKey}">
                  <span>⭐ Score: 0 / ${exercisesList.length}</span>
                </div>`
              : ''
          }
        </div>
      `
      : `
        <div class="quiz-header-bar">
          <div>
            <h3 style="margin: 0 0 4px; font-size: 1.3rem; font-weight: 800;">${escapeHTML(heading)}</h3>
            <span class="quiz-progress-counter">${totalShown} ${totalShown === 1 ? 'Question' : 'Questions'}</span>
          </div>
          ${
            exercisesList.length > 0
              ? `<div class="quiz-score-badge" id="quizScoreBadge-${sectionKey}">
                  <span>⭐ Score: 0 / ${exercisesList.length}</span>
                </div>`
              : ''
          }
        </div>
      `;
    panel.innerHTML = `
      <div class="exercises-workspace${embeddedInUnifiedPage ? ' lp-wg-embedded-workspace' : ''}">
        ${headerBarHtml}

        <div class="quiz-questions-stack">
          ${renderBlocks.map((block) => {
            if (block.kind === 'shared-match') {
              const slots = block.sharedSlots;
              const hasSharedImages = slots.some((s) => Boolean(s.image));
              const isWordBank = !hasSharedImages && slots.length > 0 && slots.every((s) => (s.text || '').length <= 24);
              const qNumbersLabel = block.items.length > 1
                ? `Questions ${block.items[0].qNum}–${block.items[block.items.length - 1].qNum}`
                : `Question ${block.items[0].qNum}`;
              const bankTypeBadge = block.isListeningShared
                ? 'Listening • Picture Matching'
                : hasSharedImages
                ? 'Picture Matching'
                : isWordBank
                ? 'Word Bank Matching'
                : 'Sentence Matching';
              const defaultGroupInstruction = block.isListeningShared
                ? 'Listen to each dialogue and choose the matching picture from above.'
                : hasSharedImages
                ? 'Look at the pictures below and choose the matching choice for each question.'
                : 'Read the choices at the top and choose the matching letter for each question below.';

              return `
                <div class="quiz-card-item quiz-shared-bank-card">
                  <div class="quiz-question-number">${escapeHTML(qNumbersLabel)} • ${escapeHTML(bankTypeBadge)}</div>
                  <h4 class="quiz-question-text">
                    ${wrapChineseInKaiti(escapeHTML(block.groupTitle || defaultGroupInstruction))}
                  </h4>

                  ${
                    hasSharedImages
                      ? `
                    <div class="quiz-shared-top-images ${slots.length === 3 || slots.length === 5 ? 'cols-3' : 'cols-2'}">
                      ${slots.map((slot) => {
                        const imgSrc = slot.image ? backendAssetUrl(slot.image) : '';
                        return `
                          <div class="quiz-shared-picture-tile">
                            <div class="quiz-picture-letter-badge">${escapeHTML(slot.letter)}</div>
                            <div class="quiz-picture-frame">
                              ${
                                imgSrc
                                  ? `<img src="${escapeHTML(imgSrc)}" data-lp-media-raw="${escapeHTML(slot.image || '')}" alt="Choice ${escapeHTML(slot.letter)}" loading="lazy" onerror="${mediaFbGuard} this.style.display='none'; this.nextElementSibling.style.display='flex';" />
                                     <div class="quiz-picture-fallback" style="display:none;">Picture ${escapeHTML(slot.letter)}</div>`
                                  : `<div class="quiz-picture-fallback">Picture ${escapeHTML(slot.letter)}</div>`
                              }
                            </div>
                            ${slot.text ? `<div class="quiz-picture-caption">${wrapChineseInKaiti(escapeHTML(slot.text))}</div>` : ''}
                          </div>
                        `;
                      }).join('')}
                    </div>
                  `
                      : slots.length === 0
                      ? `
                    <div style="padding:14px 16px; border-radius:10px; background:#fff7ed; border:1px dashed #fdba74; color:#9a3412; font-size:0.9rem; margin-bottom:12px;">
                      Shared options (A–E) have not been configured for this question group yet.
                    </div>
                  `
                      : `
                    <div class="quiz-shared-top-textbank ${isWordBank ? 'is-word-bank' : 'is-sentence-bank'}">
                      ${slots.map((slot) => `
                        <div class="quiz-shared-text-tile">
                          <span class="quiz-shared-text-badge">${escapeHTML(slot.letter)}</span>
                          <span class="quiz-shared-text-value">${wrapChineseInKaiti(escapeHTML(slot.text || slot.letter))}</span>
                        </div>
                      `).join('')}
                    </div>
                  `
                  }

                  <div class="quiz-shared-questions-list">
                    ${block.items.map(({ ex, qNum }) => {
                      const domId = `${sectionKey}-${qNum}`;
                      const exTypeSharedNorm = String(ex.type || '').trim().toLowerCase();
                      const isSharedFill =
                        exTypeSharedNorm === 'fill-blank' || exTypeSharedNorm === 'pinyin-write' || exTypeSharedNorm === 'write-hanzi';
                      const hasAudioControls = Boolean(ex.audioUrl || (!isSharedFill && ex.audioText));
                      const cleanRowQ = String(ex.question || '').trim();
                      const cleanGroupT = String(block.groupTitle || '').trim();
                      const isRedundantRowPrompt =
                        Boolean(cleanRowQ) &&
                        hasAudioControls &&
                        cleanGroupT &&
                        (cleanGroupT === cleanRowQ || cleanGroupT.includes(cleanRowQ));
                      const exStableId = getStableExerciseId(ex, sectionKey, qNum);
                      const exSource = ex.isExtra ? 'extra' : 'standard';
                      const exSub = myExerciseSubmissionsByKey[getExerciseSubmissionKey(exSource, exStableId)] || null;
                      return `
                      <div class="quiz-shared-question-row" id="quizCard-${domId}" data-audio-text="${escapeHTML(ex.audioText || '')}" data-question-text="${escapeHTML(cleanRowQ || block.groupTitle || '')}" data-ex-source="${exSource}" data-ex-id="${escapeHTML(exStableId)}" data-ex-type="${escapeHTML(ex.type || 'shared-match')}" data-ex-max-points="${escapeHTML(String(Number(ex.maxPoints) || 1))}">
                        <div class="quiz-shared-row-main">
                          <div class="quiz-shared-row-prompt">
                            <span class="quiz-shared-row-num">${qNum}.</span>
                            <div class="quiz-shared-row-text">
                              ${ex.isExtra ? `<span class="lp-extra-tag" style="margin-bottom:4px;">Batch Extra</span>` : ''}
                              ${ex.pinyin ? `<div class="quiz-shared-row-pinyin">${escapeHTML(ex.pinyin)}</div>` : ''}
                              ${
                                cleanRowQ && !isRedundantRowPrompt
                                  ? `<div class="quiz-shared-prompt-line">${formatBlankQuestionHTML(cleanRowQ)}</div>`
                                  : hasAudioControls
                                  ? ''
                                  : `<div class="quiz-shared-prompt-line muted">Choose ${slots.map((s) => s.letter).join(', ')} for Question ${qNum}</div>`
                              }
                              ${buildExerciseVideoHTML(ex)}
                              ${buildExerciseAudioHTML(ex, qNum)}
                            </div>
                          </div>
                          <div class="quiz-letter-choices" role="group" aria-label="Choices for Question ${qNum}">
                            ${slots.map((slot) => `
                              <button
                                type="button"
                                class="quiz-option-btn quiz-letter-btn"
                                data-question-index="${qNum}"
                                data-letter="${escapeHTML(slot.letter)}"
                                data-option="${escapeHTML(slot.text || slot.letter)}"
                                data-answer="${escapeHTML(ex.answer || '')}"
                                data-explanation="${escapeHTML(ex.explanation || '')}"
                              >
                                <span class="quiz-letter-label">${escapeHTML(slot.letter)}</span>
                                <span class="quiz-opt-icon"></span>
                              </button>
                            `).join('')}
                          </div>
                        </div>
                        <div class="quiz-feedback-box" id="quizFeedback-${domId}">
                          <div class="quiz-feedback-status" id="feedbackStatus-${domId}"></div>
                          <p class="quiz-explanation-text" id="feedbackText-${domId}"></p>
                        </div>
                        ${renderTeacherFeedbackInlineHTML(exSub)}
                      </div>
                    `;
                    }).join('')}
                  </div>
                </div>
              `;
            }

            if (block.kind === 'picture-fill-grid') {
              return `
                <div class="quiz-picture-blank-grid">
                  ${block.items.map(({ ex, qNum }) => {
                    const domId = `${sectionKey}-${qNum}`;
                    const rawImg = String(ex.imageUrl || ex.image_url || '').trim();
                    const imgSrc = backendAssetUrl(rawImg);
                    let displayPinyin = String(ex.pinyin || '').trim();
                    let displayQuestion = String(ex.question || '').trim();
                    if (displayPinyin.includes('\n')) {
                      const parts = displayPinyin.split('\n');
                      displayPinyin = parts[0].trim();
                      if (!displayQuestion || displayQuestion === '根据拼音写汉字。') {
                        displayQuestion = parts.slice(1).join('\n').trim();
                      }
                    }
                    const inlineSentence = buildInteractiveBlankSentenceHTML({
                      text: displayQuestion,
                      pinyinHint: ex.audioText || '',
                      domId,
                      qNum,
                      answer: ex.answer || '',
                      explanation: ex.explanation || ''
                    });
                    const exStableId = getStableExerciseId(ex, sectionKey, qNum);
                    const exSource = ex.isExtra ? 'extra' : 'standard';
                    const exSub = myExerciseSubmissionsByKey[getExerciseSubmissionKey(exSource, exStableId)] || null;
                    return `
                      <div class="quiz-picture-blank-card" id="quizCard-${domId}" data-question-text="${escapeHTML(displayQuestion)}" data-ex-source="${exSource}" data-ex-id="${escapeHTML(exStableId)}" data-ex-type="${escapeHTML(ex.type || 'fill-blank')}" data-ex-max-points="${escapeHTML(String(Number(ex.maxPoints) || 1))}">
                        <div class="quiz-picture-blank-head">
                          <span>Question ${qNum} · Fill in Blank ${ex.isExtra ? '<span class="lp-extra-tag">Batch Extra</span>' : ''}</span>
                          ${inlineSentence.blankCount > 1 ? `<span>${inlineSentence.blankCount} blanks</span>` : ''}
                        </div>
                        <div class="quiz-picture-blank-media">
                          <img
                            src="${escapeHTML(imgSrc)}"
                            data-lp-media-raw="${escapeHTML(rawImg)}"
                            alt="Picture prompt for Question ${qNum}"
                            referrerPolicy="no-referrer"
                            onerror="${mediaFbGuard} this.style.display='none'; this.nextElementSibling.style.display='flex';"
                          />
                          <div class="quiz-picture-fallback" style="display:none;">Picture ${qNum}</div>
                        </div>
                        ${
                          displayPinyin
                            ? `
                          <div class="quiz-pinyin-cue-bar" style="margin:0;">
                            <span class="quiz-pinyin-cue-label">Pinyin:</span>
                            <span class="quiz-pinyin-cue-value">${escapeHTML(displayPinyin)}</span>
                          </div>
                        `
                            : ''
                        }
                        ${
                          displayQuestion
                            ? `<div class="quiz-picture-blank-sentence${isChineseLesson ? ' chinese-kaiti' : ''}">${inlineSentence.html}</div>`
                            : ''
                        }
                        ${
                          inlineSentence.blankCount === 0
                            ? `
                          <div class="quiz-fill-answer-bar" style="margin:2px 0 0;">
                            <input
                              type="text"
                              class="quiz-fill-input chinese-kaiti"
                              id="quizFillInput-${domId}"
                              data-question-index="${qNum}"
                              data-blank-index="0"
                              data-total-blanks="1"
                              data-answer="${escapeHTML(ex.answer || '')}"
                              data-explanation="${escapeHTML(ex.explanation || '')}"
                              placeholder="Type Chinese character (汉字)..."
                              aria-label="Chinese character answer for Question ${qNum}"
                              autocomplete="off"
                            />
                          </div>
                        `
                            : ''
                        }
                        ${buildExerciseVideoHTML(ex)}
                        ${buildExerciseAudioHTML(ex, qNum)}
                        <div class="quiz-picture-blank-actions">
                          <button
                            type="button"
                            class="quiz-fill-submit-btn"
                            data-question-index="${qNum}"
                            data-answer="${escapeHTML(ex.answer || '')}"
                            data-explanation="${escapeHTML(ex.explanation || '')}"
                          >✓ Check Answer</button>
                        </div>
                        <div class="quiz-feedback-box" id="quizFeedback-${domId}">
                          <div class="quiz-feedback-status" id="feedbackStatus-${domId}"></div>
                          <p class="quiz-explanation-text" id="feedbackText-${domId}"></p>
                        </div>
                      </div>
                    `;
                  }).join('')}
                </div>
              `;
            }

            const { ex, qNum } = block;
            const domId = `${sectionKey}-${qNum}`;
            const slots = getExerciseSlots(ex);
            const isListening = isListeningExerciseType(ex.type);
            const isFillBlank =
              ex.type === 'fill-blank' ||
              ex.type === 'pinyin-write' ||
              ex.type === 'write-hanzi';
            const isListeningImgChoice = ex.type === 'listening-image-choice';
            const isImageChoice = !isFillBlank && (ex.type === 'image-choice' || isListeningImgChoice);

            let displayPinyin = ex.pinyin || '';
            let displayQuestion = ex.question || (isListening ? 'Listen to the audio and choose the correct answer.' : '');
            if (ex.type === 'pinyin-write' || ex.type === 'write-hanzi') {
              if (displayPinyin.includes('\n')) {
                const parts = displayPinyin.split('\n');
                displayPinyin = parts[0].trim();
                if (!displayQuestion || displayQuestion === '根据拼音写汉字。') {
                  displayQuestion = parts.slice(1).join('\n').trim();
                }
              }
            }

            const inlineFill = isFillBlank
              ? buildInteractiveBlankSentenceHTML({
                  text: displayQuestion,
                  pinyinHint: ex.audioText || '',
                  domId,
                  qNum,
                  answer: ex.answer || '',
                  explanation: ex.explanation || ''
                })
              : null;

            const exStableId = getStableExerciseId(ex, sectionKey, qNum);
            const exSource = ex.isExtra ? 'extra' : 'standard';
            const exSub = myExerciseSubmissionsByKey[getExerciseSubmissionKey(exSource, exStableId)] || null;
            return `
              <div class="quiz-card-item" id="quizCard-${domId}" data-audio-text="${escapeHTML(ex.audioText || '')}" data-question-text="${escapeHTML(displayQuestion)}" data-ex-source="${exSource}" data-ex-id="${escapeHTML(exStableId)}" data-ex-type="${escapeHTML(ex.type || 'multiple-choice')}" data-ex-max-points="${escapeHTML(String(Number(ex.maxPoints) || 1))}">
                <div class="quiz-question-number">Question ${qNum} • ${
              isFillBlank
                ? 'Fill in Blank'
                : isListening && isImageChoice
                ? 'Listening • Picture Multiple Choice'
                : isListening
                ? 'Listening • Multiple Choice'
                : isImageChoice
                ? 'Picture Multiple Choice'
                : 'Multiple Choice'
            }${ex.isExtra ? ' <span class="lp-extra-tag">Batch Extra</span>' : ''}</div>
                ${
                  displayPinyin
                    ? `
                  <div class="quiz-pinyin-cue-bar">
                    <span class="quiz-pinyin-cue-label">Pinyin:</span>
                    <span class="quiz-pinyin-cue-value">${escapeHTML(displayPinyin)}</span>
                  </div>
                `
                    : ''
                }
                ${
                  displayQuestion
                    ? `<h4 class="quiz-question-text" style="${isFillBlank && inlineFill && inlineFill.blankCount > 0 ? 'line-height:2.15;' : ''}">${
                        isFillBlank && inlineFill
                          ? inlineFill.html
                          : wrapChineseInKaiti(escapeHTML(displayQuestion))
                      }</h4>`
                    : ''
                }
                ${buildExerciseVideoHTML(ex)}
                ${buildExerciseAudioHTML(ex, qNum)}

                ${
                  isFillBlank
                    ? `
                  <div class="quiz-fill-answer-bar">
                    ${
                      !inlineFill || inlineFill.blankCount === 0
                        ? `
                      <input
                        type="text"
                        class="quiz-fill-input${isChineseLesson ? ' chinese-kaiti' : ''}"
                        id="quizFillInput-${domId}"
                        data-question-index="${qNum}"
                        data-blank-index="0"
                        data-total-blanks="1"
                        data-answer="${escapeHTML(ex.answer || '')}"
                        data-explanation="${escapeHTML(ex.explanation || '')}"
                        placeholder="${escapeHTML(String(ex.audioText || '').trim() || (isChineseLesson ? 'Type Chinese character (汉字)...' : 'Type your answer...'))}"
                        aria-label="${isChineseLesson ? `Chinese character answer for Question ${qNum}` : `Answer for Question ${qNum}`}"
                        autocomplete="off"
                      />
                    `
                        : ''
                    }
                    <button
                      type="button"
                      class="quiz-fill-submit-btn"
                      data-question-index="${qNum}"
                      data-answer="${escapeHTML(ex.answer || '')}"
                      data-explanation="${escapeHTML(ex.explanation || '')}"
                    >✓ Check Answer</button>
                  </div>
                `
                    : isImageChoice
                    ? `
                  <div class="quiz-image-options-grid ${isListeningImgChoice ? 'cols-2' : slots.length === 3 || slots.length === 5 ? 'cols-3' : 'cols-2'}">
                    ${slots.map((slot) => {
                      const imgSrc = slot.image ? backendAssetUrl(slot.image) : '';
                      return `
                        <button
                          type="button"
                          class="quiz-option-btn quiz-image-option-card"
                          data-question-index="${qNum}"
                          data-letter="${escapeHTML(slot.letter)}"
                          data-option="${escapeHTML(slot.text || slot.letter)}"
                          data-answer="${escapeHTML(ex.answer || '')}"
                          data-explanation="${escapeHTML(ex.explanation || '')}"
                        >
                          <div class="quiz-image-option-frame">
                            ${
                              imgSrc
                                ? `<img src="${escapeHTML(imgSrc)}" data-lp-media-raw="${escapeHTML(slot.image || '')}" alt="Option ${escapeHTML(slot.letter)}" loading="lazy" onerror="${mediaFbGuard} this.style.display='none'; this.nextElementSibling.style.display='flex';" />
                                   <div class="quiz-picture-fallback" style="display:none;">Image ${escapeHTML(slot.letter)}</div>`
                                : `<div class="quiz-picture-fallback">Option ${escapeHTML(slot.letter)}</div>`
                            }
                          </div>
                          <div class="quiz-image-option-footer">
                            <span class="quiz-image-option-letter">${escapeHTML(slot.letter)}</span>
                            ${slot.text ? `<span class="quiz-image-option-caption">${wrapChineseInKaiti(escapeHTML(slot.text))}</span>` : ''}
                            <span class="quiz-opt-icon"></span>
                          </div>
                        </button>
                      `;
                    }).join('')}
                  </div>
                `
                    : slots.length === 0
                    ? `
                  <div style="padding:14px 16px; border-radius:10px; background:#fff7ed; border:1px dashed #fdba74; color:#9a3412; font-size:0.9rem;">
                    Options have not been configured for this question yet.
                  </div>
                `
                    : `
                  <div class="quiz-options-grid">
                    ${slots.map((slot) => `
                      <button
                        type="button"
                        class="quiz-option-btn"
                        data-question-index="${qNum}"
                        data-letter="${escapeHTML(slot.letter)}"
                        data-option="${escapeHTML(slot.text || slot.letter)}"
                        data-answer="${escapeHTML(ex.answer || '')}"
                        data-explanation="${escapeHTML(ex.explanation || '')}"
                      >
                        <span class="quiz-opt-text-wrap">
                          ${isListening ? `<span class="quiz-opt-letter">${escapeHTML(slot.letter)}</span>` : ''}
                          <span>${wrapChineseInKaiti(escapeHTML(slot.text || slot.letter))}</span>
                        </span>
                        <span class="quiz-opt-icon"></span>
                      </button>
                    `).join('')}
                  </div>
                `
                }

                <div class="quiz-feedback-box" id="quizFeedback-${domId}">
                  <div class="quiz-feedback-status" id="feedbackStatus-${domId}"></div>
                  <p class="quiz-explanation-text" id="feedbackText-${domId}"></p>
                </div>
                ${renderTeacherFeedbackInlineHTML(exSub)}
              </div>
            `;
          }).join('')}
          ${openCardsHtml}
        </div>

        <div class="quiz-reset-bar${embeddedInUnifiedPage ? ' lp-wg-group-actions' : ''}">
          <button type="button" class="btn btn-secondary" id="${escapeHTML(resetBtnId)}"${embeddedInUnifiedPage ? '' : ' style="margin-right: 12px;"'}>↺ ${embeddedInUnifiedPage ? 'Reset Group' : 'Reset &amp; Retry'}</button>
          ${
            !embeddedInUnifiedPage && nextBtnId
              ? `<button type="button" class="btn btn-primary" id="${escapeHTML(nextBtnId)}">${escapeHTML(nextBtnLabel)}</button>`
              : ''
          }
        </div>
      </div>
    `;

    bindOpenAnswerCards(panel, lesson);
    if (window.LinguaBackend && typeof window.LinguaBackend.hydrateMediaElements === 'function') {
      window.LinguaBackend.hydrateMediaElements(panel);
    }

    // Attach listening play & slow controls (audio file or listening sentence TTS)
    panel.querySelectorAll('[data-listen-play]').forEach((btn) => {
      btn.onclick = () => {
        const domId = btn.getAttribute('data-listen-play');
        const audioUrl = btn.getAttribute('data-audio-url') || '';
        const speakTxt = btn.getAttribute('data-speak-text') || '';
        const rate = Number(btn.getAttribute('data-rate')) || 0.85;

        panel.querySelectorAll('.quiz-listening-play-btn, .quiz-listening-slow-btn').forEach((b) => {
          b.classList.remove('is-playing');
        });
        btn.classList.add('is-playing');
        const clearPlaying = () => btn.classList.remove('is-playing');

        const cardPlayer = document.getElementById(`quizAudioPlayer-${domId}`);
        if (audioUrl && cardPlayer) {
          try {
            if (window.LinguaAudio && typeof window.LinguaAudio.stop === 'function') {
              window.LinguaAudio.stop();
            } else if (window.speechSynthesis) {
              window.speechSynthesis.cancel();
            }
            cardPlayer.pause();
            cardPlayer.currentTime = 0;
            cardPlayer.playbackRate = rate;
            cardPlayer.onended = clearPlaying;
            cardPlayer.onerror = () => {
              if (speakTxt) {
                speakChinese(speakTxt, rate, clearPlaying);
              } else {
                clearPlaying();
              }
            };
            const p = cardPlayer.play();
            if (p && typeof p.catch === 'function') {
              p.catch(() => {
                if (speakTxt) {
                  speakChinese(speakTxt, rate, clearPlaying);
                } else {
                  clearPlaying();
                }
              });
            }
            return;
          } catch (_) {}
        }

        if (speakTxt) {
          speakChinese(speakTxt, rate, clearPlaying);
        } else {
          clearPlaying();
        }
      };
    });

    panel.querySelectorAll('[data-toggle-transcript]').forEach((btn) => {
      btn.onclick = () => {
        const domId = btn.getAttribute('data-toggle-transcript');
        const box = document.getElementById(`quizTranscript-${domId}`);
        if (!box) return;
        const nextHidden = !box.hidden;
        box.hidden = nextHidden;
        btn.textContent = nextHidden ? '👁 Show Sentence' : '🙈 Hide Sentence';
      };
    });

    // Attach TTS listen listeners for optional audio read-aloud
    panel.querySelectorAll('.quiz-tts-btn:not([data-listen-play])').forEach((btn) => {
      btn.onclick = () => {
        const txt = btn.getAttribute('data-speak-text');
        if (txt) speakChinese(txt);
      };
    });

    if (window.LinguaAudio && typeof window.LinguaAudio.enhanceInlineAudioPlayers === 'function') {
      window.LinguaAudio.enhanceInlineAudioPlayers(panel);
    }

    // Attach quiz multiple-choice / shared-match answer validation listeners
    panel.querySelectorAll('.quiz-option-btn').forEach((btn) => {
      btn.onclick = () => {
        const qNum = btn.dataset.questionIndex;
        const selectedLetter = btn.dataset.letter || '';
        const selected = btn.dataset.option || selectedLetter;
        const correct = btn.dataset.answer || '';
        const explanation = btn.dataset.explanation || '';

        handleQuizSelection(sectionKey, qNum, selected, selectedLetter, correct, explanation, exercisesList.length);
      };
    });

    // Attach fill-in-the-blank Chinese character validation listeners (button + Enter key)
    panel.querySelectorAll('.quiz-fill-submit-btn').forEach((btn) => {
      btn.onclick = () => {
        const qNum = btn.dataset.questionIndex;
        handleFillBlankSubmit(
          sectionKey,
          qNum,
          btn.dataset.answer || '',
          btn.dataset.explanation || '',
          exercisesList.length
        );
      };
    });

    panel.querySelectorAll('.quiz-fill-input, .quiz-inline-blank-input').forEach((inp) => {
      inp.addEventListener('compositionstart', () => {
        inp._isComposing = true;
      });
      inp.addEventListener('compositionend', () => {
        inp._isComposing = false;
      });
      inp.onkeydown = (e) => {
        if (e.key === 'Enter') {
          if (e.isComposing || inp._isComposing || e.keyCode === 229) return;
          e.preventDefault();
          const qNum = inp.dataset.questionIndex;
          const card = document.getElementById(`quizCard-${sectionKey}-${qNum}`);
          const allCardInputs = card
            ? Array.from(card.querySelectorAll('.quiz-inline-blank-input, .quiz-fill-input'))
            : [inp];
          const myIdx = allCardInputs.indexOf(inp);
          if (myIdx >= 0 && myIdx < allCardInputs.length - 1) {
            const nextEmpty = allCardInputs.slice(myIdx + 1).find((el) => !el.disabled && !String(el.value || '').trim());
            if (nextEmpty) {
              nextEmpty.focus();
              return;
            }
          }
          handleFillBlankSubmit(
            sectionKey,
            qNum,
            inp.dataset.answer || '',
            inp.dataset.explanation || '',
            exercisesList.length
          );
        }
      };
    });

    const resetBtn = document.getElementById(resetBtnId);
    if (resetBtn) {
      resetBtn.onclick = () => {
        exerciseAnswersState[sectionKey] = {};
        if (sectionKey === 'listening') {
          renderListeningSection(lesson);
        } else if (String(sectionKey || '').startsWith('writing-')) {
          renderWritingSection(lesson);
        } else {
          renderReadingSection(lesson);
        }
      };
    }

    const nextBtn = nextBtnId ? document.getElementById(nextBtnId) : null;
    if (nextBtn) {
      const fromTab = String(sectionKey || '').startsWith('writing') ? 'writing' : sectionKey;
      nextBtn.onclick = () => handleWorkspaceNextTabClick(fromTab, nextTab);
    }
    refreshWorkspaceTabGatingUI(lesson);
  }

  function normalizeChineseBlankAnswer(val) {
    return String(val || '')
      .replace(/[\s\u3000]+/g, '')
      .replace(/[，。！？、,.!?]/g, '')
      .trim()
      .toLowerCase();
  }

  function parseFillBlankAnswerSlots(rawCorrect, blankCount) {
    const raw = String(rawCorrect || '').trim();
    let rawSlots = [];
    if (blankCount > 1) {
      if (raw.includes(';;')) {
        rawSlots = raw.split(';;');
      } else if (/[;；]/.test(raw)) {
        rawSlots = raw.split(/[;；]/);
      } else {
        rawSlots = [raw];
      }
    } else {
      rawSlots = [raw];
    }
    const perBlank = [];
    for (let i = 0; i < Math.max(1, blankCount); i++) {
      const slotRaw = String(rawSlots[i] || '').trim();
      const accepted = slotRaw
        .split(blankCount > 1 ? /[/|、]+/ : /[/|;；、]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      perBlank.push(accepted);
    }
    return perBlank;
  }

  function buildCompletedModelSentenceHTML(questionText, perBlankAccepted) {
    const raw = String(questionText || '');
    const tokenRe = /(\(\s*\)|（\s*）|\[\s*(?:blank)?\s*\]|_{2,}|＿{2,})/gi;
    if (!tokenRe.test(raw)) {
      const primary = perBlankAccepted.map((arr) => arr[0] || '').filter(Boolean).join(' / ');
      return `<strong>${wrapChineseInKaiti(escapeHTML(primary))}</strong>`;
    }
    let idx = 0;
    const parts = raw.split(/(\(\s*\)|（\s*）|\[\s*(?:blank)?\s*\]|_{2,}|＿{2,})/gi);
    return parts
      .map((seg, i) => {
        if (i % 2 === 1) {
          const ansList = perBlankAccepted[idx++] || [];
          const primary = ansList[0] || '___';
          return `<span class="quiz-fill-model-highlight chinese-kaiti">${escapeHTML(primary)}</span>`;
        }
        return wrapChineseInKaiti(escapeHTML(seg));
      })
      .join('');
  }

  function updateSectionScoreBadge(sectionKey, totalQuestions) {
    const safeTotal = Math.max(1, Number(totalQuestions) || 1);
    const correctCount = Object.values(exerciseAnswersState[sectionKey] || {}).filter(Boolean).length;
    const scoreBadge = document.getElementById(`quizScoreBadge-${sectionKey}`);
    if (scoreBadge) {
      scoreBadge.innerHTML = `<span>⭐ Score: ${correctCount} / ${safeTotal} (${Math.round((correctCount / safeTotal) * 100)}%)</span>`;
    }
  }

  function ensureFeedbackActionsContainer(feedbackBox, domId) {
    if (!feedbackBox) return null;
    let actionsEl = document.getElementById(`feedbackActions-${domId}`);
    if (!actionsEl) {
      actionsEl = document.createElement('div');
      actionsEl.className = 'quiz-feedback-actions';
      actionsEl.id = `feedbackActions-${domId}`;
      feedbackBox.appendChild(actionsEl);
    }
    return actionsEl;
  }

  function resetFillBlankQuestion(sectionKey, qNum, totalQuestions) {
    const domId = `${sectionKey}-${qNum}`;
    const card = document.getElementById(`quizCard-${domId}`);
    if (!card) return;

    const inputEls = Array.from(card.querySelectorAll('.quiz-inline-blank-input, .quiz-fill-input'));
    const isMultiBlank = inputEls.length > 1;
    let firstRetryInput = null;

    inputEls.forEach((el, idx) => {
      const keepCorrectBlank = isMultiBlank && el.classList.contains('correct');
      if (keepCorrectBlank) {
        el.disabled = true;
        return;
      }
      el.value = '';
      el.disabled = false;
      el.classList.remove('correct', 'incorrect');
      const markEl = document.getElementById(`quizBlankMark-${domId}-${idx}`);
      if (markEl) {
        markEl.className = 'quiz-inline-blank-mark';
        markEl.textContent = '';
      }
      if (!firstRetryInput) firstRetryInput = el;
    });

    const submitBtn = card.querySelector('.quiz-fill-submit-btn');
    if (submitBtn) submitBtn.disabled = false;

    const feedbackBox = document.getElementById(`quizFeedback-${domId}`);
    if (feedbackBox) {
      feedbackBox.classList.remove('active');
      const actionsEl = document.getElementById(`feedbackActions-${domId}`);
      if (actionsEl) actionsEl.innerHTML = '';
    }

    if (exerciseAnswersState[sectionKey]) {
      delete exerciseAnswersState[sectionKey][qNum];
    }
    updateSectionScoreBadge(sectionKey, totalQuestions);

    if (firstRetryInput && typeof firstRetryInput.focus === 'function') {
      try {
        firstRetryInput.focus();
      } catch (_) {}
    }
  }

  function resetChoiceQuestion(sectionKey, qNum, totalQuestions) {
    const domId = `${sectionKey}-${qNum}`;
    const card = document.getElementById(`quizCard-${domId}`);
    if (!card) return;

    card.querySelectorAll('.quiz-option-btn').forEach((btn) => {
      btn.disabled = false;
      btn.classList.remove('correct', 'incorrect');
      const iconEl = btn.querySelector('.quiz-opt-icon');
      if (iconEl) iconEl.textContent = '';
    });

    const feedbackBox = document.getElementById(`quizFeedback-${domId}`);
    if (feedbackBox) {
      feedbackBox.classList.remove('active');
      const actionsEl = document.getElementById(`feedbackActions-${domId}`);
      if (actionsEl) actionsEl.innerHTML = '';
    }

    if (exerciseAnswersState[sectionKey]) {
      delete exerciseAnswersState[sectionKey][qNum];
    }
    updateSectionScoreBadge(sectionKey, totalQuestions);
  }

  function handleFillBlankSubmit(sectionKey, qNum, correct, explanation, totalQuestions) {
    const domId = `${sectionKey}-${qNum}`;
    const card = document.getElementById(`quizCard-${domId}`);
    if (!card) return;

    const inputEls = Array.from(card.querySelectorAll('.quiz-inline-blank-input, .quiz-fill-input'));
    if (!inputEls.length) return;

    // Require at least some text in every active blank before grading
    const firstEmpty = inputEls.find((el) => !el.disabled && !normalizeChineseBlankAnswer(el.value));
    if (firstEmpty) {
      firstEmpty.focus();
      return;
    }

    const perBlankAccepted = parseFillBlankAnswerSlots(correct, inputEls.length);
    let allCorrect = true;
    let wrongCount = 0;

    inputEls.forEach((el, idx) => {
      const userNorm = normalizeChineseBlankAnswer(el.value);
      const accepted = perBlankAccepted[idx] || [];
      const blankOk = accepted.some((ans) => normalizeChineseBlankAnswer(ans) === userNorm);
      if (!blankOk) {
        allCorrect = false;
        wrongCount += 1;
      }

      el.disabled = true;
      el.classList.remove('correct', 'incorrect');
      el.classList.add(blankOk ? 'correct' : 'incorrect');

      const markEl = document.getElementById(`quizBlankMark-${domId}-${idx}`);
      if (markEl) {
        markEl.className = `quiz-inline-blank-mark ${blankOk ? 'correct' : 'incorrect'}`;
        markEl.textContent = blankOk ? '✓' : '✗';
      }
    });

    const submitBtn = card.querySelector('.quiz-fill-submit-btn');
    if (submitBtn) submitBtn.disabled = true;

    const feedbackBox = document.getElementById(`quizFeedback-${domId}`);
    const statusEl = document.getElementById(`feedbackStatus-${domId}`);
    const textEl = document.getElementById(`feedbackText-${domId}`);
    const actionsEl = ensureFeedbackActionsContainer(feedbackBox, domId);

    const questionText = card.dataset.questionText || '';
    const modelSentenceHtml = buildCompletedModelSentenceHTML(questionText, perBlankAccepted);

    if (feedbackBox) {
      feedbackBox.classList.add('active');
      if (allCorrect) {
        statusEl.className = 'quiz-feedback-status correct';
        statusEl.innerHTML = '<span>✅ Correct! Great job!</span>';
        textEl.innerHTML = wrapChineseInKaiti(escapeHTML(explanation || 'Well done!'));
        if (actionsEl) actionsEl.innerHTML = '';
        playSound('correct');
      } else {
        statusEl.className = 'quiz-feedback-status incorrect';
        statusEl.innerHTML =
          inputEls.length > 1 && wrongCount < inputEls.length
            ? '<span>❌ Almost there! Correct blanks are saved — try the marked blank again.</span>'
            : '<span>❌ Incorrect. Give it another try!</span>';
        textEl.innerHTML = '';
        if (actionsEl) {
          actionsEl.innerHTML = `
            <button type="button" class="quiz-retry-btn" data-retry-fill="${escapeHTML(domId)}">↺ Try Again</button>
            <button type="button" class="quiz-reveal-btn" data-reveal-fill="${escapeHTML(domId)}">👁 Show Answer</button>
          `;
          const retryBtn = actionsEl.querySelector('[data-retry-fill]');
          const revealBtn = actionsEl.querySelector('[data-reveal-fill]');
          if (retryBtn) {
            retryBtn.onclick = () => resetFillBlankQuestion(sectionKey, qNum, totalQuestions);
          }
          if (revealBtn) {
            revealBtn.onclick = () => {
              statusEl.innerHTML = `<span>❌ Incorrect. Model answer: ${modelSentenceHtml}</span>`;
              textEl.innerHTML = wrapChineseInKaiti(escapeHTML(explanation || 'Review the model answer and try again!'));
              revealBtn.remove();
            };
          }
        }
        playSound('incorrect');
      }
    }

    if (!exerciseAnswersState[sectionKey]) exerciseAnswersState[sectionKey] = {};
    exerciseAnswersState[sectionKey][qNum] = allCorrect;
    updateSectionScoreBadge(sectionKey, totalQuestions);

    const resolvedSkill =
      sectionKey === 'listening'
        ? 'listening'
        : String(sectionKey || '').startsWith('writing')
        ? 'writing'
        : 'reading';
    const answeredEntries = Object.values(exerciseAnswersState[sectionKey]);
    const correctEntries = answeredEntries.filter(Boolean).length;
    const sectionPct = Math.round((correctEntries / Math.max(1, totalQuestions)) * 100);
    const expectedText =
      (perBlankAccepted.flat().find((x) => String(x || '').trim()) || String(correct || '').split(/[;|/；]/)[0] || '').trim() ||
      questionText.slice(0, 40);
    const pinyinCue = card.querySelector('.quiz-pinyin-cue-value')?.textContent?.trim() || '';
    trackLessonSkillExercise({
      lessonId: activeLesson && activeLesson.id,
      skill: resolvedSkill,
      attemptedDelta: 1,
      correctDelta: allCorrect ? 1 : 0,
      scorePct: sectionPct,
      completed: answeredEntries.length >= Math.max(1, totalQuestions) && sectionPct >= 60,
      missedItem: allCorrect
        ? null
        : {
            text: expectedText.slice(0, 60),
            pinyin: pinyinCue.slice(0, 100),
            meaning: String(explanation || '').trim().slice(0, 120)
          }
    });
    if (activeLesson) {
      const exId = card.dataset.exId || getStableExerciseId({ question: questionText }, sectionKey, qNum);
      submitLessonExerciseAnswer({
        lessonId: activeLesson.id,
        lessonTitle: activeLesson.title || '',
        exerciseSource: card.dataset.exSource === 'extra' ? 'extra' : 'standard',
        exerciseId: exId,
        skill: resolvedSkill,
        exerciseType: card.dataset.exType || 'fill-blank',
        questionSnapshot: questionText.slice(0, 600),
        studentAnswer: inputEls.map((el) => String(el.value || '').trim()).join(' | '),
        isCorrect: allCorrect,
        isOpenAnswer: false,
        maxPoints: Number(card.dataset.exMaxPoints) || 1
      });
      if (String(sectionKey || '').startsWith('writing')) {
        markWorkspaceTabSessionSatisfied(activeLesson.id, 'writing');
      }
      refreshWorkspaceTabGatingUI(activeLesson);
    }
  }

  function handleQuizSelection(sectionKey, qNum, selected, selectedLetter, correct, explanation, totalQuestions) {
    const domId = `${sectionKey}-${qNum}`;
    const card = document.getElementById(`quizCard-${domId}`);
    if (!card) return;

    const selNorm = String(selected || '').trim().toLowerCase();
    const selLetterNorm = String(selectedLetter || '').trim().toLowerCase();
    const corrNorm = String(correct || '').trim().toLowerCase();
    const isLetterAnswer = ['a', 'b', 'c', 'd', 'e'].includes(corrNorm);

    const isOptionMatch = (optText, optLetter) => {
      const oText = String(optText || '').trim().toLowerCase();
      const oLet = String(optLetter || '').trim().toLowerCase();
      if (!corrNorm) return false;
      if (isLetterAnswer) {
        return oLet === corrNorm;
      }
      return oText === corrNorm || (oText && (oText.startsWith(corrNorm) || corrNorm.startsWith(oText)));
    };

    const isCorrect = isLetterAnswer
      ? selLetterNorm === corrNorm
      : isOptionMatch(selected, selectedLetter);

    let resolvedCorrectDisplay = String(correct || '').trim();
    const optionButtons = Array.from(card.querySelectorAll('.quiz-option-btn'));

    // Disable buttons on this question card / row; only highlight correct choice immediately if answered right
    optionButtons.forEach((btn) => {
      btn.disabled = true;
      btn.classList.remove('correct', 'incorrect');
      const opt = btn.dataset.option || '';
      const letVal = btn.dataset.letter || '';
      const iconEl = btn.querySelector('.quiz-opt-icon');
      if (iconEl) iconEl.textContent = '';

      if (isOptionMatch(opt, letVal)) {
        if (isLetterAnswer && opt && opt.toLowerCase() !== letVal.toLowerCase()) {
          resolvedCorrectDisplay = `${letVal} — ${opt}`;
        } else if (isLetterAnswer && letVal) {
          resolvedCorrectDisplay = letVal;
        }
        if (isCorrect) {
          btn.classList.add('correct');
          if (iconEl) iconEl.textContent = '✓';
        }
      } else if (
        !isCorrect &&
        ((selLetterNorm && letVal.toLowerCase() === selLetterNorm) || (!selLetterNorm && opt.toLowerCase() === selNorm))
      ) {
        btn.classList.add('incorrect');
        if (iconEl) iconEl.textContent = '✗';
      }
    });

    // Update feedback box
    const feedbackBox = document.getElementById(`quizFeedback-${domId}`);
    const statusEl = document.getElementById(`feedbackStatus-${domId}`);
    const textEl = document.getElementById(`feedbackText-${domId}`);
    const actionsEl = ensureFeedbackActionsContainer(feedbackBox, domId);

    const transcript = sectionKey === 'listening' ? (card.dataset.audioText || '') : '';
    const buildExplanationHtml = (fallbackMsg) => {
      const baseExplanation = wrapChineseInKaiti(escapeHTML(explanation || fallbackMsg));
      return transcript
        ? `<div style="margin-bottom:4px;"><strong>🔊 Listening Sentence:</strong> ${wrapChineseInKaiti(escapeHTML(transcript))}</div>${baseExplanation}`
        : baseExplanation;
    };

    if (feedbackBox) {
      feedbackBox.classList.add('active');
      if (isCorrect) {
        statusEl.className = 'quiz-feedback-status correct';
        statusEl.innerHTML = '<span>✅ Correct! Great job!</span>';
        textEl.innerHTML = buildExplanationHtml('Well done!');
        if (actionsEl) actionsEl.innerHTML = '';
        playSound('correct');
      } else {
        statusEl.className = 'quiz-feedback-status incorrect';
        statusEl.innerHTML = '<span>❌ Incorrect. Give it another try!</span>';
        textEl.innerHTML = '';
        if (actionsEl) {
          actionsEl.innerHTML = `
            <button type="button" class="quiz-retry-btn" data-retry-choice="${escapeHTML(domId)}">↺ Try Again</button>
            <button type="button" class="quiz-reveal-btn" data-reveal-choice="${escapeHTML(domId)}">👁 Show Answer</button>
          `;
          const retryBtn = actionsEl.querySelector('[data-retry-choice]');
          const revealBtn = actionsEl.querySelector('[data-reveal-choice]');
          if (retryBtn) {
            retryBtn.onclick = () => resetChoiceQuestion(sectionKey, qNum, totalQuestions);
          }
          if (revealBtn) {
            revealBtn.onclick = () => {
              optionButtons.forEach((btn) => {
                const opt = btn.dataset.option || '';
                const letVal = btn.dataset.letter || '';
                const iconEl = btn.querySelector('.quiz-opt-icon');
                if (isOptionMatch(opt, letVal)) {
                  btn.classList.add('correct');
                  if (iconEl) iconEl.textContent = '✓';
                }
              });
              statusEl.innerHTML = `<span>❌ Incorrect. The correct answer is: <strong>${wrapChineseInKaiti(escapeHTML(resolvedCorrectDisplay))}</strong></span>`;
              textEl.innerHTML = buildExplanationHtml('Keep practicing!');
              revealBtn.remove();
            };
          }
        }
        playSound('incorrect');
      }
    }

    if (!exerciseAnswersState[sectionKey]) exerciseAnswersState[sectionKey] = {};
    exerciseAnswersState[sectionKey][qNum] = isCorrect;
    updateSectionScoreBadge(sectionKey, totalQuestions);

    const resolvedSkill =
      sectionKey === 'listening'
        ? 'listening'
        : String(sectionKey || '').startsWith('writing')
        ? 'writing'
        : 'reading';
    const answeredEntries = Object.values(exerciseAnswersState[sectionKey]);
    const correctEntries = answeredEntries.filter(Boolean).length;
    const sectionPct = Math.round((correctEntries / Math.max(1, totalQuestions)) * 100);
    const strippedCorrect = resolvedCorrectDisplay.replace(/^[A-Ea-e]\s*[—\-:：.]\s*/, '').trim();
    const missedTextCandidate = strippedCorrect || transcript || card.dataset.questionText || resolvedCorrectDisplay;
    const pinyinCue = card.querySelector('.quiz-pinyin-cue-value')?.textContent?.trim() || '';
    trackLessonSkillExercise({
      lessonId: activeLesson && activeLesson.id,
      skill: resolvedSkill,
      attemptedDelta: 1,
      correctDelta: isCorrect ? 1 : 0,
      scorePct: sectionPct,
      completed: answeredEntries.length >= Math.max(1, totalQuestions) && sectionPct >= 60,
      missedItem: isCorrect
        ? null
        : {
            text: String(missedTextCandidate || '').trim().slice(0, 60),
            pinyin: pinyinCue.slice(0, 100),
            meaning: String(explanation || '').trim().slice(0, 120)
          }
    });
    if (activeLesson) {
      const exId = card.dataset.exId || getStableExerciseId({ question: card.dataset.questionText || transcript }, sectionKey, qNum);
      submitLessonExerciseAnswer({
        lessonId: activeLesson.id,
        lessonTitle: activeLesson.title || '',
        exerciseSource: card.dataset.exSource === 'extra' ? 'extra' : 'standard',
        exerciseId: exId,
        skill: resolvedSkill,
        exerciseType: card.dataset.exType || 'multiple-choice',
        questionSnapshot: String(card.dataset.questionText || transcript || `Question ${qNum}`).slice(0, 600),
        studentAnswer: selectedLetter ? `${selectedLetter}${selected && selected !== selectedLetter ? ' — ' + selected : ''}` : String(selected || ''),
        selectedOption: selectedLetter || String(selected || ''),
        isCorrect,
        isOpenAnswer: false,
        maxPoints: Number(card.dataset.exMaxPoints) || 1
      });
      if (String(sectionKey || '').startsWith('writing')) {
        markWorkspaceTabSessionSatisfied(activeLesson.id, 'writing');
      }
      refreshWorkspaceTabGatingUI(activeLesson);
    }
  }

  // --- SECTION 3: WRITING WITH STROKE ORDER ---
  let drawnStrokes = [];
  let strokeScores = [];
  let currentStrokePoints = [];
  let strokeOrderDemoTimer = null;
  let currentHanziWriter = null;
  let activeWritingWord = null;
  let activeWritingChar = null;
  let activeWritingLesson = null;
  let activeWritingChars = [];
  let consecutiveMistakesOnStep = 0;
  let canvasCssSize = 320;
  let canvasPaddingPx = 12;
  let writingHintFlashTimer = null;
  let activeCanvasLoadToken = 0;
  const hanziCharDataCache = Object.create(null);
  const glyphStrokeCounts = Object.create(null);
  const hanziPreloadPromises = Object.create(null);

  function clearWritingAutoAdvanceTimer() {
    if (writingAutoAdvanceTimer) {
      clearTimeout(writingAutoAdvanceTimer);
      writingAutoAdvanceTimer = null;
    }
  }

  function extractHanziGlyphs(rawText) {
    const matches = String(rawText || '').match(/[\u4e00-\u9fa5]/g);
    return matches ? matches : [];
  }

  function splitWritingWordTokens(rawText) {
    const rawParts = String(rawText || '')
      .split(/[\s,，、;；·/|]+/)
      .map(s => s.trim())
      .filter(Boolean);
    const tokens = [];
    rawParts.forEach(part => {
      const glyphs = extractHanziGlyphs(part);
      if (glyphs.length) {
        tokens.push({ wordText: glyphs.join(''), glyphs });
      }
    });
    if (!tokens.length) {
      const fallbackGlyphs = extractHanziGlyphs(rawText);
      if (fallbackGlyphs.length) {
        tokens.push({ wordText: fallbackGlyphs.join(''), glyphs: fallbackGlyphs });
      }
    }
    return tokens;
  }

  function preloadHanziCharData(charToLoad) {
    const clean = (String(charToLoad || '').match(/[\u4e00-\u9fa5]/) || [''])[0];
    if (!clean) return;
    if (getLoadedHanziCharData(clean)) return;
    if (hanziPreloadPromises[clean]) return;
    hanziPreloadPromises[clean] = fetch(
      `https://cdn.jsdelivr.net/npm/hanzi-writer-data@2.0.1/${encodeURIComponent(clean)}.json`
    )
      .then(res => {
        const ct = res && res.headers ? String(res.headers.get('content-type') || '') : '';
        if (!res.ok || /text\/html/i.test(ct)) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then(data => {
        if (data && Array.isArray(data.medians) && data.medians.length > 0) {
          hanziCharDataCache[clean] = data;
          glyphStrokeCounts[clean] = data.medians.length;
        }
      })
      .catch(() => {});
  }

  function buildWordAutoPinyin(hanziText) {
    const tokens = splitWritingWordTokens(hanziText);
    if (!tokens.length) return '';
    const mapObj = typeof HANZI_PINYIN_MAP !== 'undefined' ? HANZI_PINYIN_MAP : {};
    const wordPinyins = tokens
      .map(tok => tok.glyphs.map(ch => mapObj[ch] || '').filter(Boolean).join(' '))
      .filter(Boolean);
    return wordPinyins.join(' · ');
  }

  function getWritingSlotPinyin(glyph, fullWordPinyin, slotIdx) {
    const tokens = String(fullWordPinyin || '')
      .replace(/[!,?.;:'"—\-()（）·/]/g, ' ')
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (tokens.length > 0 && tokens[slotIdx]) {
      return tokens[slotIdx];
    }
    const mapObj = typeof HANZI_PINYIN_MAP !== 'undefined' ? HANZI_PINYIN_MAP : {};
    return mapObj[glyph] || '';
  }

  function buildWritingSlotQueue(chars, selectedIdx, allInSequence) {
    const list = Array.isArray(chars) ? chars : [];
    if (!list.length) return [];
    const targetIndices = allInSequence
      ? list.map((_, idx) => idx)
      : [Math.max(0, Math.min(list.length - 1, selectedIdx || 0))];

    const queue = [];
    let wordCounter = 0;

    targetIndices.forEach(itemIdx => {
      const item = list[itemIdx];
      if (!item) return;
      const tokens = splitWritingWordTokens(item.character);
      if (!tokens.length) return;

      const rawPinyinGroups = String(item.pinyin || '')
        .split(/[·/]/)
        .map(s => s.trim())
        .filter(Boolean);

      tokens.forEach((tok, tokIdx) => {
        const wordPinyin =
          tokens.length === 1
            ? String(item.pinyin || '').trim()
            : rawPinyinGroups[tokIdx] || buildWordAutoPinyin(tok.wordText);
        const wordMeaning = String(item.meaning || '').trim();
        const isFirstWordInQueue = wordCounter === 0;

        tok.glyphs.forEach((glyph, gIdx) => {
          const isSingleGlyphWord = tok.glyphs.length === 1 && tokens.length === 1;
          queue.push({
            queueIndex: queue.length,
            glyph,
            wordText: tok.wordText,
            wordGlyphs: tok.glyphs,
            wordPinyin,
            wordMeaning,
            radical: isSingleGlyphWord ? String(item.radical || '').trim() : '',
            strokeCount: isSingleGlyphWord ? item.strokeCount : 0,
            strokeOrderSteps: isSingleGlyphWord ? String(item.strokeOrderSteps || '').trim() : '',
            audioUrl: gIdx === 0 ? String(item.audioUrl || item.audio_url || item.audio || '').trim() : '',
            wordIndexInQueue: wordCounter,
            glyphIndexInWord: gIdx,
            totalGlyphsInWord: tok.glyphs.length,
            isNewWordBoundary: !isFirstWordInQueue && gIdx === 0,
            sourceItemIndex: itemIdx
          });
        });

        wordCounter++;
      });
    });

    return queue;
  }

  function getCustomWordsForLesson(lessonId) {
    const key = String(lessonId || 'global').trim().toLowerCase() || 'global';
    const list = customWritingWordsByLesson[key];
    return Array.isArray(list) ? list : [];
  }

  function saveCustomWordsForLesson(lessonId, list) {
    const key = String(lessonId || 'global').trim().toLowerCase() || 'global';
    customWritingWordsByLesson[key] = list;
    try {
      localStorage.setItem(CUSTOM_WRITING_STORAGE_KEY, JSON.stringify(customWritingWordsByLesson));
    } catch (_) {}
  }

  function getLessonWritingPools(lesson) {
    const lessonId = lesson && lesson.id;
    const adminChars = allWriting
      .filter(w => isSameLessonId(w.lessonId || w.lesson_id, lessonId) && extractHanziGlyphs(w.character).length > 0)
      .slice()
      .sort((a, b) => (Number(a.order || a.order_num) || 0) - (Number(b.order || b.order_num) || 0))
      .map(w => ({
        ...w,
        character: String(w.character || '').trim(),
        source: 'admin'
      }));

    const vocabChars = allVocabulary
      .filter(v => isSameLessonId(v.lessonId || v.lesson_id, lessonId) && extractHanziGlyphs(v.character).length > 0)
      .slice()
      .sort((a, b) => (Number(a.order || a.order_num) || 0) - (Number(b.order || b.order_num) || 0))
      .map(v => ({
        ...v,
        character: String(v.character || '').trim(),
        strokeCount: 0,
        radical: '',
        strokeOrderSteps: '',
        source: 'vocab'
      }));

    const customChars = getCustomWordsForLesson(lessonId)
      .filter(c => extractHanziGlyphs(c && c.character).length > 0)
      .map(c => ({
        ...c,
        character: String(c.character || '').trim(),
        source: 'custom'
      }));

    return { adminChars, vocabChars, customChars };
  }

  function renderHeroWordDisplay(wordText, glyphs, activeIdxInWord, wordSlotMap) {
    if (!glyphs || glyphs.length <= 1) {
      return escapeHTML(wordText || (glyphs && glyphs[0]) || '');
    }
    return glyphs
      .map((g, idx) => {
        const isDone = Boolean(wordSlotMap && wordSlotMap[idx] && wordSlotMap[idx].completed);
        const isAct = idx === activeIdxInWord;
        const cls = `hero-word-glyph${isAct ? ' is-active' : ''}${isDone ? ' is-done' : ''}`;
        return `<span class="${cls}" data-hero-glyph-index="${idx}">${escapeHTML(g)}</span>`;
      })
      .join('');
  }

  // --- STROKE ORDER RULES ENGINE (HanziStroke Standard) ---
  function getCharacterStrokeRule(char) {
    const rules = {
      "水": {
        name: "Center Before Sides (先中间后两边)",
        explanation: "In vertically symmetrical characters like 水, write the central vertical hook (亅) first to establish character structure and balance, then draw the left side (㇇ノ), and finally the right side (㇏).",
        steps: "1. 亅 Center Vertical Hook  2. ㇇ Left Horizontal Slant  3. ノ Left Fall  4. ㇏ Right Fall"
      },
      "小": {
        name: "Center Before Sides (先中间后两边)",
        explanation: "Write the central vertical hook (亅) first, followed by the left dot (丶) and right dot (丶).",
        steps: "1. 亅 Center Vertical Hook  2. 丶 Left Dot  3. 丶 Right Dot"
      },
      "十": {
        name: "Horizontal Before Vertical (先横后竖)",
        explanation: "When horizontal and vertical strokes cross, draw horizontal strokes before vertical strokes.",
        steps: "1. 一 Main Horizontal  2. 丨 Center Vertical"
      },
      "人": {
        name: "Left-Falling Before Right-Falling (先撇后捺)",
        explanation: "When left-falling (撇) and right-falling (捺) strokes cross, write the left-falling stroke first.",
        steps: "1. ノ Left Falling  2. ㇏ Right Falling"
      },
      "大": {
        name: "Horizontal First & Left-Falling Before Right-Falling",
        explanation: "Write the top horizontal stroke (一) first, then the left-falling stroke (ノ), and finally the right-falling stroke (㇏).",
        steps: "1. 一 Main Horizontal  2. ノ Left Falling  3. ㇏ Right Falling"
      },
      "日": {
        name: "Inside Before Closing (先内后封口)",
        explanation: "Draw the outer frame top & left, fill the inside content, then seal the enclosure with the bottom horizontal stroke.",
        steps: "1. 丨 Left Vertical  2. 𠃍 Top-Right Corner  3. 一 Middle Bar  4. 一 Bottom Closing Bar"
      },
      "早": {
        name: "Top to Bottom (先上后下)",
        explanation: "Write the top component (日) first following inside-before-closing, then write the lower component (十).",
        steps: "1. 丨 Left Vertical  2. 𠃍 Top-Right Corner  3. 一 Middle Bar  4. 一 Bottom Bar  5. 一 Cross Bar  6. 丨 Central Vertical"
      },
      "好": {
        name: "Left to Right (先左后右)",
        explanation: "For side-by-side structures, write the left radical component (女) first, then write the right component (子).",
        steps: "1. ㄑ Slant Angle  2. ノ Left Falling  3. 一 Cross Bar  4. 乛 Top Hook  5. 亅 Vertical Hook  6. 一 Center Bar"
      },
      "三": {
        name: "Top to Bottom (先上后下)",
        explanation: "Write horizontal strokes sequentially from top to bottom.",
        steps: "1. 一 Top Bar  2. 一 Middle Bar  3. 一 Bottom Bar"
      },
      "我": {
        name: "Left to Right & Top to Bottom (先左后右，先上后下)",
        explanation: "Follow standard stroke order sequence: left top slant (丿), main horizontal (一), vertical hook (亅), lower rising stroke (提), slant hook (㇂), middle slant (撇), and top-right dot (点).",
        steps: "1. 丿 Top Left Fall  2. 一 Main Horizontal  3. 亅 Vertical Hook  4. 提 Lower Rising  5. ㇂ Slant Hook  6. 撇 Middle Left Fall  7. 丶 Top Right Dot"
      }
    };

    if (rules[char]) {
      return rules[char];
    }

    return {
      name: "Standard Stroke Rules (先上后下，先左后右)",
      explanation: "Follow standard Chinese stroke order guidelines: top to bottom, left to right, horizontal before vertical, and center before sides.",
      steps: `Follow standard stroke order for ${char}: top to bottom, left to right, outside to inside.`
    };
  }

  function openStrokeRulesModal() {
    const existing = document.getElementById("strokeRulesModal");
    if (existing) existing.remove();

    const modal = document.createElement("div");
    modal.id = "strokeRulesModal";
    modal.className = "practice-modal-backdrop";
    modal.innerHTML = `
      <div class="practice-modal-card" style="max-width: 680px; text-align: left;">
        <div class="practice-modal-header">
          <div class="practice-modal-title">
            <span>📜 7 Core Rules of Chinese Stroke Order (<span class="chinese-kaiti" style="font-family: 'KaiTi', 'STKaiti', '楷体', 'Kaiti SC', 'Ma Shan Zheng', serif;">汉字笔顺规则</span>)</span>
          </div>
          <button type="button" class="practice-modal-close-btn" id="btnCloseRulesModal" aria-label="Close">✕</button>
        </div>

        <p style="font-size: 0.92rem; color: #64748b; margin-bottom: 12px; line-height: 1.5;">
          Mastering stroke order ensures correct character balance, aesthetics, and writing speed. Refer to these 7 fundamental rules from Hanzi stroke standards:
        </p>

        <div class="stroke-rules-grid">
          <div class="stroke-rule-card">
            <div class="stroke-rule-card-title">1. Top to Bottom (<span class="chinese-kaiti" style="font-family: 'KaiTi', 'STKaiti', '楷体', serif;">先上后下</span>)</div>
            <div class="stroke-rule-card-desc">Upper components or strokes are written before lower ones.</div>
            <div class="stroke-rule-card-example">Examples: <strong class="chinese-kaiti" style="font-family: 'KaiTi', 'STKaiti', '楷体', 'Kaiti SC', serif; font-size: 1.2rem; letter-spacing: 0.1em;">三, 言, 早</strong></div>
          </div>

          <div class="stroke-rule-card">
            <div class="stroke-rule-card-title">2. Left to Right (<span class="chinese-kaiti" style="font-family: 'KaiTi', 'STKaiti', '楷体', serif;">先左后右</span>)</div>
            <div class="stroke-rule-card-desc">Left components are written before right components.</div>
            <div class="stroke-rule-card-example">Examples: <strong class="chinese-kaiti" style="font-family: 'KaiTi', 'STKaiti', '楷体', 'Kaiti SC', serif; font-size: 1.2rem; letter-spacing: 0.1em;">好, 明, 做, 你</strong></div>
          </div>

          <div class="stroke-rule-card">
            <div class="stroke-rule-card-title">3. Horizontal Before Vertical (<span class="chinese-kaiti" style="font-family: 'KaiTi', 'STKaiti', '楷体', serif;">先横后竖</span>)</div>
            <div class="stroke-rule-card-desc">When strokes cross, write horizontal strokes before vertical strokes.</div>
            <div class="stroke-rule-card-example">Examples: <strong class="chinese-kaiti" style="font-family: 'KaiTi', 'STKaiti', '楷体', 'Kaiti SC', serif; font-size: 1.2rem; letter-spacing: 0.1em;">十, 干, 木</strong></div>
          </div>

          <div class="stroke-rule-card">
            <div class="stroke-rule-card-title">4. Left-Falling Before Right-Falling (<span class="chinese-kaiti" style="font-family: 'KaiTi', 'STKaiti', '楷体', serif;">先撇后捺</span>)</div>
            <div class="stroke-rule-card-desc">Draw left-falling diagonal strokes (撇) before right-falling ones (捺).</div>
            <div class="stroke-rule-card-example">Examples: <strong class="chinese-kaiti" style="font-family: 'KaiTi', 'STKaiti', '楷体', 'Kaiti SC', serif; font-size: 1.2rem; letter-spacing: 0.1em;">人, 八, 大</strong></div>
          </div>

          <div class="stroke-rule-card Highlight">
            <div class="stroke-rule-card-title">5. Center Before Sides (<span class="chinese-kaiti" style="font-family: 'KaiTi', 'STKaiti', '楷体', serif;">先中间后两边</span>) ⭐</div>
            <div class="stroke-rule-card-desc">For symmetrical characters, write the central vertical spine first, then left and right sides.</div>
            <div class="stroke-rule-card-example">Examples: <strong class="chinese-kaiti" style="font-family: 'KaiTi', 'STKaiti', '楷体', 'Kaiti SC', serif; font-size: 1.2rem; letter-spacing: 0.1em;">水, 小, 办</strong></div>
          </div>

          <div class="stroke-rule-card">
            <div class="stroke-rule-card-title">6. Outside Before Inside (<span class="chinese-kaiti" style="font-family: 'KaiTi', 'STKaiti', '楷体', serif;">先外后内</span>)</div>
            <div class="stroke-rule-card-desc">Draw outer surrounding frame strokes before writing inside contents.</div>
            <div class="stroke-rule-card-example">Examples: <strong class="chinese-kaiti" style="font-family: 'KaiTi', 'STKaiti', '楷体', 'Kaiti SC', serif; font-size: 1.2rem; letter-spacing: 0.1em;">月, 同, 风</strong></div>
          </div>

          <div class="stroke-rule-card">
            <div class="stroke-rule-card-title">7. Inside Before Closing (<span class="chinese-kaiti" style="font-family: 'KaiTi', 'STKaiti', '楷体', serif;">先内后封口</span>)</div>
            <div class="stroke-rule-card-desc">For full enclosures, fill the inner contents before drawing the bottom closing stroke.</div>
            <div class="stroke-rule-card-example">Examples: <strong class="chinese-kaiti" style="font-family: 'KaiTi', 'STKaiti', '楷体', 'Kaiti SC', serif; font-size: 1.2rem; letter-spacing: 0.1em;">国, 日, 回</strong></div>
          </div>
        </div>
      </div>
    `;

    document.body.appendChild(modal);

    const closeBtn = document.getElementById("btnCloseRulesModal");
    if (closeBtn) closeBtn.onclick = () => modal.remove();
  }

  function formatTranslateVerdictUI(verdict) {
    const v = String(verdict || '').trim().toLowerCase();
    if (v === 'correct') return { label: 'Correct', bg: '#dcfce7', color: '#166534', border: '#86efac' };
    if (v === 'partially_correct') return { label: 'Partially Correct', bg: '#fef3c7', color: '#92400e', border: '#fcd34d' };
    if (v === 'incorrect') return { label: 'Incorrect', bg: '#fee2e2', color: '#991b1b', border: '#fca5a5' };
    return { label: 'Pending Teacher Review', bg: '#f1f5f9', color: '#334155', border: '#cbd5e1' };
  }

  function formatTranslateSourceLabel(source) {
    const s = String(source || '').trim().toLowerCase();
    if (s === 'exact_match') return 'Exact Match';
    if (s === 'ai_graded') return 'AI Graded';
    if (s === 'ai_override') return 'AI Override';
    if (s === 'teacher_override') return 'Teacher Override';
    if (s === 'pending_teacher') return 'Pending Teacher Review';
    return 'Graded';
  }

  function buildTranslateResultCardHTML(record, referenceAnswer, explanation, options = {}) {
    if (!record) return '';
    const isQfa = Boolean(options && options.isQuestionFromAnswer);
    const isPic = Boolean(options && options.isDescribePicture);
    const isTeacherOverride =
      record.status === 'graded' ||
      String(record.gradingSource || '').toLowerCase() === 'teacher_override' ||
      (record.teacherScore !== null && record.teacherScore !== undefined);
    const maxPts = Number(record.maxPoints) > 0 ? Number(record.maxPoints) : 100;
    const scorePct =
      record.scorePct !== null && record.scorePct !== undefined && Number.isFinite(Number(record.scorePct))
        ? Math.max(0, Math.min(100, Math.round(Number(record.scorePct))))
        : isTeacherOverride && record.teacherScore !== null && record.teacherScore !== undefined
        ? Math.max(0, Math.min(100, Math.round((Number(record.teacherScore) / maxPts) * 100)))
        : null;
    const verdictKey =
      record.verdict ||
      (scorePct === null
        ? 'pending'
        : scorePct >= 85
        ? 'correct'
        : scorePct >= 40
        ? 'partially_correct'
        : 'incorrect');
    const vStyle = formatTranslateVerdictUI(verdictKey);
    const sourceText = isTeacherOverride
      ? `Teacher Override${record.gradedByName ? ` (${record.gradedByName})` : ''}`
      : formatTranslateSourceLabel(record.gradingSource || (record.status === 'pending_review' ? 'pending_teacher' : 'ai_graded'));
    const primaryRef = String(referenceAnswer || record.referenceAnswer || '')
      .split(/\s*(?:\|\||\||;;|\n)\s*/)
      .map((s) => s.trim())
      .filter(Boolean)[0] || '';
    const suggestionLabel = isQfa ? 'Suggested Question:' : isPic ? 'AI Suggested Sentence:' : 'Suggested English:';
    const referenceLabel = isQfa ? 'Reference Question:' : isPic ? 'Model Sentence:' : 'Reference Answer:';

    return `
      <div style="margin-top:12px; padding:12px 14px; border-radius:12px; background:${vStyle.bg}; border:1px solid ${vStyle.border}; display:flex; flex-direction:column; gap:8px;">
        <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;">
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <strong style="font-size:0.9rem; color:${vStyle.color};">${escapeHTML(vStyle.label)}${scorePct !== null ? ` · ${scorePct}%` : ''}</strong>
            <span style="padding:2px 9px; border-radius:999px; font-size:0.74rem; font-weight:700; background:rgba(255,255,255,0.85); color:#1e293b; border:1px solid rgba(15,23,42,0.12);">
              ${escapeHTML(sourceText)}
            </span>
          </div>
          ${record.warning ? `<span style="font-size:0.76rem; color:#9a3412;">${escapeHTML(record.warning)}</span>` : ''}
        </div>
        ${
          record.teacherFeedback
            ? `<div style="padding:8px 10px; border-radius:8px; background:rgba(255,255,255,0.88); font-size:0.86rem; color:#0f172a; border-left:3px solid #2563eb;">
                 <div style="font-size:0.74rem; font-weight:700; color:#1d4ed8; margin-bottom:2px;">Teacher Feedback${record.gradedByName ? ` (${escapeHTML(record.gradedByName)})` : ''}</div>
                 <div>${escapeHTML(record.teacherFeedback)}</div>
               </div>`
            : ''
        }
        ${
          record.aiFeedback
            ? `<div style="font-size:0.86rem; color:#1e293b; line-height:1.5;">
                 ${isTeacherOverride ? '<strong style="color:#475569;">AI Note:</strong> ' : ''}${escapeHTML(record.aiFeedback)}
               </div>`
            : ''
        }
        ${
          record.aiSuggestion && String(record.gradingSource || '') !== 'exact_match'
            ? `<div style="font-size:0.84rem; color:#0f766e;"><strong>${suggestionLabel}</strong> ${escapeHTML(record.aiSuggestion)}</div>`
            : ''
        }
        ${
          primaryRef
            ? `<div style="font-size:0.84rem; color:#334155; padding-top:6px; border-top:1px dashed rgba(15,23,42,0.14);">
                 <strong>${referenceLabel}</strong> ${escapeHTML(primaryRef)}
               </div>`
            : ''
        }
        ${
          explanation
            ? `<div style="font-size:0.82rem; color:#475569;"><strong>Note:</strong> ${escapeHTML(explanation)}</div>`
            : ''
        }
      </div>
    `;
  }

  function renderSentenceTranslateSection(contentContainer, lesson, rawItems, options = {}) {
    if (!contentContainer) return;
    const items = Array.isArray(rawItems) ? rawItems : [];
    const embeddedInUnifiedPage = Boolean(options && options.embeddedInUnifiedPage);
    const groupTitle = String((options && options.groupTitle) || '').trim() || 'Translate the Sentence';
    const groupKicker = String((options && options.groupKicker) || '').trim();
    const stateKey = String((options && options.groupKey) || 'writing-translate');

    if (!items.length) {
      if (embeddedInUnifiedPage) {
        contentContainer.innerHTML = '';
        return;
      }
      contentContainer.innerHTML = `
        <div class="quiz-card-item" style="text-align:center; padding:48px 24px; background:#f8fafc; border:1px dashed #cbd5e1; border-radius:16px; color:#64748b;">
          <div style="font-size:2.2rem; margin-bottom:10px;" aria-hidden="true">🌐</div>
          <h3 style="margin:0 0 8px; font-size:1.18rem; font-weight:700; color:#1e293b;">No Translate the Sentence Exercises Yet</h3>
          <p style="margin:0 auto; max-width:460px; font-size:0.95rem; line-height:1.6;">
            There are currently no sentence translation exercises added for this lesson yet.
          </p>
        </div>
        <div class="writing-bottom-nav-bar" style="display: flex; justify-content: flex-end; margin-top: 28px;">
          <button type="button" class="btn btn-primary btn-lg" id="btnBottomNextToPronunciation">
            Continue to Speaking 🎤 →
          </button>
        </div>
      `;
      const btnNext = document.getElementById('btnBottomNextToPronunciation');
      if (btnNext) btnNext.onclick = () => handleWorkspaceNextTabClick('writing', 'speaking');
      refreshWorkspaceTabGatingUI(lesson);
      return;
    }

    if (!exerciseAnswersState[stateKey]) {
      exerciseAnswersState[stateKey] = {};
    }

    const resolveItemRecord = (ex, idx) => {
      const exSource = ex.isExtra ? 'extra' : 'standard';
      const stableOrder = Number(ex.order) > 0 ? Number(ex.order) : idx + 1;
      const stableId = getStableExerciseId(ex, 'writing-translate', stableOrder);
      const subKey = getExerciseSubmissionKey(exSource, stableId);
      const serverSub = myExerciseSubmissionsByKey[subKey] || null;
      const localRec = localTranslationStateByKey[subKey] || null;
      let activeRec = localRec || serverSub || null;
      if (serverSub && localRec) {
        if (serverSub.status === 'graded' || String(serverSub.updatedAt || '') >= String(localRec.updatedAt || '')) {
          activeRec = serverSub;
        }
      }
      if (activeRec && (activeRec.verdict || activeRec.status === 'graded' || activeRec.status === 'auto_graded')) {
        exerciseAnswersState[stateKey][idx + 1] = activeRec.verdict === 'correct';
      }
      return { exSource, stableId, subKey, activeRec };
    };

    const checkedCount = items.reduce((acc, ex, idx) => {
      const { activeRec } = resolveItemRecord(ex, idx);
      return acc + (activeRec ? 1 : 0);
    }, 0);

    const cardsHtml = items
      .map((ex, idx) => {
        const { exSource, stableId, subKey, activeRec } = resolveItemRecord(ex, idx);
        const promptText = String(ex.question || '').trim();
        const referenceAnswer = String(ex.answer || ex.correctAnswer || '').trim();
        const hintText = String(ex.audioText || ex.rubricHint || '').trim();
        const explanation = String(ex.explanation || '').trim();
        const imgRaw = safeStudentMediaUrl(ex.imageUrl || ex.image_url || '');
        const imgSrc = imgRaw ? backendAssetUrl(imgRaw) : '';
        const prevAnswer = activeRec ? String(activeRec.studentAnswer || '') : '';
        const safeDomKey = `${idx}-${shortExerciseHash(subKey)}`;

        return `
          <div class="quiz-card-item lp-translate-card" data-translate-card="${escapeHTML(safeDomKey)}" style="display:flex; flex-direction:column; gap:12px;">
            <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;">
              <div class="quiz-question-number" style="margin:0;">
                Question ${idx + 1} • Translate to English
                ${ex.isExtra ? '<span class="lp-extra-tag">Batch Extra</span>' : ''}
              </div>
              <span style="font-size:0.75rem; font-weight:600; color:#64748b;">Exact match + AI grading</span>
            </div>

            ${
              imgSrc
                ? `<div class="lp-open-media-wrap"><img src="${escapeHTML(imgSrc)}" data-lp-media-raw="${escapeHTML(imgRaw)}" alt="Translation prompt visual" loading="lazy" style="max-height:180px; border-radius:10px;" onerror="if(window.LinguaBackend && window.LinguaBackend.tryNextMediaFallback && window.LinguaBackend.tryNextMediaFallback(this, this.getAttribute('data-lp-media-raw'))) return; this.style.display='none';" /></div>`
                : ''
            }

            <div class="lp-wg-prompt-box">
              <div class="lp-wg-prompt-label">Source Sentence</div>
              <div class="lp-wg-prompt-text">${escapeHTML(promptText || '(No source sentence set)')}</div>
              ${
                hintText
                  ? `<div class="lp-wg-prompt-hint">Hint: ${escapeHTML(hintText)}</div>`
                  : ''
              }
            </div>

            <div>
              <label style="display:block; font-size:0.78rem; font-weight:700; color:#334155; margin-bottom:5px;">Your English Translation</label>
              <textarea
                rows="2"
                class="lp-open-answer-input"
                data-translate-input
                maxlength="1200"
                placeholder="${escapeHTML(hintText ? `Translate into English… (${hintText})` : 'Type your English translation here…')}"
                style="width:100%; border-radius:10px; border:1px solid #cbd5e1; padding:10px 12px; font-size:0.98rem; line-height:1.5; resize:vertical;"
              >${escapeHTML(prevAnswer)}</textarea>
            </div>

            <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
              <button
                type="button"
                class="btn btn-primary"
                data-translate-submit
                data-tr-idx="${idx}"
                data-tr-source="${escapeHTML(exSource)}"
                data-tr-id="${escapeHTML(stableId)}"
                data-tr-key="${escapeHTML(subKey)}"
                data-tr-max-pts="${escapeHTML(String(Number(ex.maxPoints) > 0 ? Number(ex.maxPoints) : 100))}"
              >${activeRec ? 'Check Again' : 'Check Translation'}</button>
              <span data-translate-status style="font-size:0.82rem; color:#64748b;"></span>
            </div>

            <div data-translate-result>${buildTranslateResultCardHTML(activeRec, referenceAnswer, explanation)}</div>
          </div>
        `;
      })
      .join('');

    const headerHtml = embeddedInUnifiedPage
      ? `
        <div class="lp-wg-section-head">
          <div class="lp-wg-section-head-main">
            ${groupKicker ? `<div class="lp-wg-section-kicker">${escapeHTML(groupKicker)}</div>` : ''}
            <h3 class="lp-wg-section-title">${escapeHTML(groupTitle)}</h3>
            <p class="lp-wg-section-desc">Translate each sentence into natural English. Exact matches score 100% instantly; near-matches are evaluated by AI and can be reviewed by your teacher.</p>
          </div>
          <span class="lp-wg-progress-counter" data-group-progress-pill>${checkedCount} / ${items.length} Checked</span>
        </div>
      `
      : `
        <div class="quiz-section-header" style="display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap; margin-bottom:16px;">
          <div>
            <h3 style="margin:0; font-size:1.2rem; font-weight:800; color:#0f172a;">🌐 ${escapeHTML(groupTitle)}</h3>
            <p style="margin:4px 0 0; font-size:0.86rem; color:#64748b;">
              Translate each sentence into natural English. Exact matches score 100% instantly; near-matches are evaluated by AI and can be reviewed or overridden by your teacher.
            </p>
          </div>
          <div style="display:flex; align-items:center; gap:8px;">
            <span class="lp-wg-progress-counter" data-group-progress-pill>${checkedCount} / ${items.length} Checked</span>
          </div>
        </div>
      `;

    contentContainer.innerHTML = `
      ${headerHtml}
      <div class="quiz-questions-stack" style="display:flex; flex-direction:column; gap:16px;">
        ${cardsHtml}
      </div>
      ${
        embeddedInUnifiedPage
          ? ''
          : `
        <div class="writing-bottom-nav-bar" style="display: flex; justify-content: flex-end; margin-top: 28px;">
          <button type="button" class="btn btn-primary btn-lg" id="btnBottomNextToPronunciation">
            Continue to Speaking 🎤 →
          </button>
        </div>
      `
      }
    `;

    contentContainer.querySelectorAll('.lp-translate-card').forEach((card) => {
      const btn = card.querySelector('[data-translate-submit]');
      const ta = card.querySelector('[data-translate-input]');
      const statusEl = card.querySelector('[data-translate-status]');
      const resultSlot = card.querySelector('[data-translate-result]');
      if (!btn || !ta) return;
      const idx = Number(btn.getAttribute('data-tr-idx'));
      const item = items[idx];
      if (!item) return;

      const handleCheck = async () => {
        const studentAnswer = String(ta.value || '').trim();
        if (!studentAnswer) {
          if (statusEl) statusEl.textContent = 'Please type your English translation first.';
          ta.focus();
          return;
        }
        const exSource = btn.getAttribute('data-tr-source') || 'standard';
        const stableId = btn.getAttribute('data-tr-id') || '';
        const subKey = btn.getAttribute('data-tr-key') || '';
        const maxPoints = Number(btn.getAttribute('data-tr-max-pts')) || 100;
        const referenceAnswer = String(item.answer || item.correctAnswer || '').trim();
        const acceptedAnswers = String(item.optionA || '').trim();
        const hint = String(item.audioText || item.rubricHint || '').trim();
        const explanation = String(item.explanation || '').trim();

        btn.disabled = true;
        const prevBtnText = btn.textContent;
        btn.textContent = 'Checking…';
        if (statusEl) statusEl.textContent = 'Checking exact match & AI evaluation…';

        const resp = await callGradeTranslationApi({
          lessonId: lesson.id,
          lessonTitle: lesson.title || '',
          exerciseId: stableId,
          exerciseSource: exSource,
          sourceSentence: String(item.question || '').trim(),
          referenceAnswer,
          acceptedAnswers,
          hint,
          studentAnswer,
          maxPoints
        });

        btn.disabled = false;
        if (!resp || !resp.success) {
          btn.textContent = prevBtnText;
          if (statusEl) statusEl.textContent = (resp && resp.error) || 'Could not grade right now. Please try again.';
          return;
        }

        const grading = resp.grading || {};
        const mergedRecord = resp.submission
          ? { ...resp.submission, warning: resp.warning || '' }
          : {
              studentAnswer,
              referenceAnswer,
              verdict: grading.verdict || 'pending',
              scorePct: grading.scorePct ?? null,
              gradingSource: grading.gradingSource || 'ai_graded',
              aiFeedback: grading.aiFeedback || '',
              aiSuggestion: grading.aiSuggestion || '',
              status: resp.aiUnavailable ? 'pending_review' : 'auto_graded',
              warning: resp.warning || '',
              updatedAt: new Date().toISOString()
            };

        localTranslationStateByKey[subKey] = mergedRecord;
        if (resp.submission) {
          myExerciseSubmissionsByKey[subKey] = resp.submission;
        }
        exerciseAnswersState[stateKey][idx + 1] = mergedRecord.verdict === 'correct';

        btn.textContent = 'Check Again';
        if (statusEl) {
          statusEl.textContent = resp.submission
            ? 'Saved to your record (teacher can review or override).'
            : 'Checked! Sign in to save grades for teacher review.';
        }
        if (resultSlot) {
          resultSlot.innerHTML = buildTranslateResultCardHTML(mergedRecord, referenceAnswer, explanation);
        }
        const progressPill = contentContainer.querySelector('[data-group-progress-pill]');
        if (progressPill) {
          const doneNow = items.reduce((acc, it, i) => {
            const stableOrder = Number(it.order) > 0 ? Number(it.order) : i + 1;
            const k = getExerciseSubmissionKey(it.isExtra ? 'extra' : 'standard', getStableExerciseId(it, 'writing-translate', stableOrder));
            return acc + (localTranslationStateByKey[k] || myExerciseSubmissionsByKey[k] ? 1 : 0);
          }, 0);
          progressPill.textContent = `${doneNow} / ${items.length} Checked`;
        }
        markTabActivitySatisfied(lesson.id, 'writing');
        refreshWorkspaceTabGatingUI(lesson);
      };

      btn.onclick = handleCheck;
      ta.addEventListener('keydown', (evt) => {
        if ((evt.metaKey || evt.ctrlKey) && evt.key === 'Enter') {
          evt.preventDefault();
          void handleCheck();
        }
      });
    });

    if (!embeddedInUnifiedPage) {
      const btnNext = document.getElementById('btnBottomNextToPronunciation');
      if (btnNext) btnNext.onclick = () => handleWorkspaceNextTabClick('writing', 'speaking');
      refreshWorkspaceTabGatingUI(lesson);
    }
  }

  function renderQuestionFromAnswerSection(contentContainer, lesson, rawItems, options = {}) {
    if (!contentContainer) return;
    const items = Array.isArray(rawItems) ? rawItems : [];
    const embeddedInUnifiedPage = Boolean(options && options.embeddedInUnifiedPage);
    const groupTitle = String((options && options.groupTitle) || '').trim() || 'Write the questions for the given answers.';
    const groupKicker = String((options && options.groupKicker) || '').trim();
    const stateKey = String((options && options.groupKey) || 'writing-qfa');

    if (!items.length) {
      if (embeddedInUnifiedPage) {
        contentContainer.innerHTML = '';
        return;
      }
      contentContainer.innerHTML = `
        <div class="quiz-card-item" style="text-align:center; padding:48px 24px; background:#f8fafc; border:1px dashed #cbd5e1; border-radius:16px; color:#64748b;">
          <div style="font-size:2.2rem; margin-bottom:10px;" aria-hidden="true">❓</div>
          <h3 style="margin:0 0 8px; font-size:1.18rem; font-weight:700; color:#1e293b;">No &ldquo;Write the questions for the given answers.&rdquo; Exercises Yet</h3>
          <p style="margin:0 auto; max-width:460px; font-size:0.95rem; line-height:1.6;">
            There are currently no question-writing exercises added for this lesson yet.
          </p>
        </div>
        <div class="writing-bottom-nav-bar" style="display: flex; justify-content: flex-end; margin-top: 28px;">
          <button type="button" class="btn btn-primary btn-lg" id="btnBottomNextToPronunciation">
            Continue to Speaking 🎤 →
          </button>
        </div>
      `;
      const btnNext = document.getElementById('btnBottomNextToPronunciation');
      if (btnNext) btnNext.onclick = () => handleWorkspaceNextTabClick('writing', 'speaking');
      refreshWorkspaceTabGatingUI(lesson);
      return;
    }

    if (!exerciseAnswersState[stateKey]) {
      exerciseAnswersState[stateKey] = {};
    }

    const resolveItemRecord = (ex, idx) => {
      const exSource = ex.isExtra ? 'extra' : 'standard';
      const stableOrder = Number(ex.order) > 0 ? Number(ex.order) : idx + 1;
      const stableId = getStableExerciseId(ex, 'writing-qfa', stableOrder);
      const subKey = getExerciseSubmissionKey(exSource, stableId);
      const serverSub = myExerciseSubmissionsByKey[subKey] || null;
      const localRec = localTranslationStateByKey[subKey] || null;
      let activeRec = localRec || serverSub || null;
      if (serverSub && localRec) {
        if (serverSub.status === 'graded' || String(serverSub.updatedAt || '') >= String(localRec.updatedAt || '')) {
          activeRec = serverSub;
        }
      }
      if (activeRec && (activeRec.verdict || activeRec.status === 'graded' || activeRec.status === 'auto_graded')) {
        exerciseAnswersState[stateKey][idx + 1] = activeRec.verdict === 'correct';
      }
      return { exSource, stableId, subKey, activeRec };
    };

    const checkedCount = items.reduce((acc, ex, idx) => {
      const { activeRec } = resolveItemRecord(ex, idx);
      return acc + (activeRec ? 1 : 0);
    }, 0);

    const cardsHtml = items
      .map((ex, idx) => {
        const { exSource, stableId, subKey, activeRec } = resolveItemRecord(ex, idx);
        const givenAnswerText = String(ex.question || '').trim();
        const referenceQuestion = String(ex.answer || ex.correctAnswer || '').trim();
        const explanation = String(ex.explanation || '').trim();
        const imgRaw = safeStudentMediaUrl(ex.imageUrl || ex.image_url || '');
        const imgSrc = imgRaw ? backendAssetUrl(imgRaw) : '';
        const prevQuestion = activeRec ? String(activeRec.studentAnswer || '') : '';
        const safeDomKey = `${idx}-${shortExerciseHash(subKey)}`;

        return `
          <div class="quiz-card-item lp-qfa-card" data-qfa-card="${escapeHTML(safeDomKey)}" style="display:flex; flex-direction:column; gap:12px;">
            <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;">
              <div class="quiz-question-number" style="margin:0;">
                Item ${idx + 1} • Write the Question
                ${ex.isExtra ? '<span class="lp-extra-tag">Batch Extra</span>' : ''}
              </div>
              <span style="font-size:0.75rem; font-weight:600; color:#64748b;">Exact match + AI grading</span>
            </div>

            ${
              imgSrc
                ? `<div class="lp-open-media-wrap"><img src="${escapeHTML(imgSrc)}" data-lp-media-raw="${escapeHTML(imgRaw)}" alt="Exercise visual" loading="lazy" style="max-height:180px; border-radius:10px;" onerror="if(window.LinguaBackend && window.LinguaBackend.tryNextMediaFallback && window.LinguaBackend.tryNextMediaFallback(this, this.getAttribute('data-lp-media-raw'))) return; this.style.display='none';" /></div>`
                : ''
            }

            <div>
              <label style="display:flex; align-items:center; gap:6px; font-size:0.8rem; font-weight:700; color:#1e293b; margin-bottom:5px;">
                <span style="display:inline-flex; align-items:center; justify-content:center; width:22px; height:22px; border-radius:6px; background:#eff6ff; color:#1d4ed8; font-size:0.75rem; font-weight:800;">Q</span>
                <span>Question (Write your question here)</span>
              </label>
              <textarea
                rows="2"
                class="lp-open-answer-input"
                data-qfa-input
                maxlength="1200"
                placeholder="Write the question for the given answer below…"
                style="width:100%; border-radius:10px; border:1px solid #cbd5e1; padding:10px 12px; font-size:0.98rem; line-height:1.5; resize:vertical;"
              >${escapeHTML(prevQuestion)}</textarea>
            </div>

            <div class="lp-wg-prompt-box">
              <div class="lp-wg-prompt-label" style="display:flex; align-items:center; gap:6px;">
                <span style="display:inline-flex; align-items:center; justify-content:center; width:20px; height:20px; border-radius:6px; background:#ecfdf5; color:#047857; font-size:0.72rem; font-weight:800;">A</span>
                <span>Given Answer</span>
              </div>
              <div class="lp-wg-prompt-text">${escapeHTML(givenAnswerText || '(No answer set)')}</div>
            </div>

            <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
              <button
                type="button"
                class="btn btn-primary"
                data-qfa-submit
                data-qfa-idx="${idx}"
                data-qfa-source="${escapeHTML(exSource)}"
                data-qfa-id="${escapeHTML(stableId)}"
                data-qfa-key="${escapeHTML(subKey)}"
                data-qfa-max-pts="${escapeHTML(String(Number(ex.maxPoints) > 0 ? Number(ex.maxPoints) : 100))}"
              >${activeRec ? 'Check Again' : 'Check Question'}</button>
              <span data-qfa-status style="font-size:0.82rem; color:#64748b;"></span>
            </div>

            <div data-qfa-result>${buildTranslateResultCardHTML(activeRec, referenceQuestion, explanation, { isQuestionFromAnswer: true })}</div>
          </div>
        `;
      })
      .join('');

    const headerHtml = embeddedInUnifiedPage
      ? `
        <div class="lp-wg-section-head">
          <div class="lp-wg-section-head-main">
            ${groupKicker ? `<div class="lp-wg-section-kicker">${escapeHTML(groupKicker)}</div>` : ''}
            <h3 class="lp-wg-section-title">${escapeHTML(groupTitle)}</h3>
            <p class="lp-wg-section-desc">Read each given answer and write the matching English question in the blank above it. Exact matches score 100% instantly; natural alternates are graded by AI and can be reviewed by your teacher.</p>
          </div>
          <span class="lp-wg-progress-counter" data-group-progress-pill>${checkedCount} / ${items.length} Checked</span>
        </div>
      `
      : `
        <div class="quiz-section-header" style="display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap; margin-bottom:16px;">
          <div>
            <h3 style="margin:0; font-size:1.2rem; font-weight:800; color:#0f172a;">❓ ${escapeHTML(groupTitle)}</h3>
            <p style="margin:4px 0 0; font-size:0.86rem; color:#64748b;">
              Read each given answer and write the matching English question in the blank above it. Exact matches score 100% instantly; natural alternates are graded by AI and can be reviewed or overridden by your teacher.
            </p>
          </div>
          <div style="display:flex; align-items:center; gap:8px;">
            <span class="lp-wg-progress-counter" data-group-progress-pill>${checkedCount} / ${items.length} Checked</span>
          </div>
        </div>
      `;

    contentContainer.innerHTML = `
      ${headerHtml}
      <div class="quiz-questions-stack" style="display:flex; flex-direction:column; gap:16px;">
        ${cardsHtml}
      </div>
      ${
        embeddedInUnifiedPage
          ? ''
          : `
        <div class="writing-bottom-nav-bar" style="display: flex; justify-content: flex-end; margin-top: 28px;">
          <button type="button" class="btn btn-primary btn-lg" id="btnBottomNextToPronunciation">
            Continue to Speaking 🎤 →
          </button>
        </div>
      `
      }
    `;

    contentContainer.querySelectorAll('.lp-qfa-card').forEach((card) => {
      const btn = card.querySelector('[data-qfa-submit]');
      const ta = card.querySelector('[data-qfa-input]');
      const statusEl = card.querySelector('[data-qfa-status]');
      const resultSlot = card.querySelector('[data-qfa-result]');
      if (!btn || !ta) return;
      const idx = Number(btn.getAttribute('data-qfa-idx'));
      const item = items[idx];
      if (!item) return;

      const handleCheck = async () => {
        const studentAnswer = String(ta.value || '').trim();
        if (!studentAnswer) {
          if (statusEl) statusEl.textContent = 'Please write your question first.';
          ta.focus();
          return;
        }
        const exSource = btn.getAttribute('data-qfa-source') || 'standard';
        const stableId = btn.getAttribute('data-qfa-id') || '';
        const subKey = btn.getAttribute('data-qfa-key') || '';
        const maxPoints = Number(btn.getAttribute('data-qfa-max-pts')) || 100;
        const referenceAnswer = String(item.answer || item.correctAnswer || '').trim();
        const acceptedAnswers = String(item.optionA || '').trim();
        const explanation = String(item.explanation || '').trim();

        btn.disabled = true;
        const prevBtnText = btn.textContent;
        btn.textContent = 'Checking…';
        if (statusEl) statusEl.textContent = 'Checking exact match & AI evaluation…';

        const resp = await callGradeTranslationApi({
          lessonId: lesson.id,
          lessonTitle: lesson.title || '',
          exerciseId: stableId,
          exerciseSource: exSource,
          exerciseType: 'question-from-answer',
          sourceSentence: String(item.question || '').trim(),
          referenceAnswer,
          acceptedAnswers,
          hint: '',
          studentAnswer,
          maxPoints
        });

        btn.disabled = false;
        if (!resp || !resp.success) {
          btn.textContent = prevBtnText;
          if (statusEl) statusEl.textContent = (resp && resp.error) || 'Could not grade right now. Please try again.';
          return;
        }

        const grading = resp.grading || {};
        const mergedRecord = resp.submission
          ? { ...resp.submission, warning: resp.warning || '' }
          : {
              studentAnswer,
              referenceAnswer,
              verdict: grading.verdict || 'pending',
              scorePct: grading.scorePct ?? null,
              gradingSource: grading.gradingSource || 'ai_graded',
              aiFeedback: grading.aiFeedback || '',
              aiSuggestion: grading.aiSuggestion || '',
              status: resp.aiUnavailable ? 'pending_review' : 'auto_graded',
              warning: resp.warning || '',
              updatedAt: new Date().toISOString()
            };

        localTranslationStateByKey[subKey] = mergedRecord;
        if (resp.submission) {
          myExerciseSubmissionsByKey[subKey] = resp.submission;
        }
        exerciseAnswersState[stateKey][idx + 1] = mergedRecord.verdict === 'correct';

        btn.textContent = 'Check Again';
        if (statusEl) {
          statusEl.textContent = resp.submission
            ? 'Saved to your record (teacher can review or override).'
            : 'Checked! Sign in to save grades for teacher review.';
        }
        if (resultSlot) {
          resultSlot.innerHTML = buildTranslateResultCardHTML(mergedRecord, referenceAnswer, explanation, { isQuestionFromAnswer: true });
        }
        const progressPill = contentContainer.querySelector('[data-group-progress-pill]');
        if (progressPill) {
          const doneNow = items.reduce((acc, it, i) => {
            const stableOrder = Number(it.order) > 0 ? Number(it.order) : i + 1;
            const k = getExerciseSubmissionKey(it.isExtra ? 'extra' : 'standard', getStableExerciseId(it, 'writing-qfa', stableOrder));
            return acc + (localTranslationStateByKey[k] || myExerciseSubmissionsByKey[k] ? 1 : 0);
          }, 0);
          progressPill.textContent = `${doneNow} / ${items.length} Checked`;
        }
        markTabActivitySatisfied(lesson.id, 'writing');
        refreshWorkspaceTabGatingUI(lesson);
      };

      btn.onclick = handleCheck;
      ta.addEventListener('keydown', (evt) => {
        if ((evt.metaKey || evt.ctrlKey) && evt.key === 'Enter') {
          evt.preventDefault();
          void handleCheck();
        }
      });
    });

    if (!embeddedInUnifiedPage) {
      const btnNext = document.getElementById('btnBottomNextToPronunciation');
      if (btnNext) btnNext.onclick = () => handleWorkspaceNextTabClick('writing', 'speaking');
      refreshWorkspaceTabGatingUI(lesson);
    }
  }

  function renderDescribePictureSection(contentContainer, lesson, rawItems, options = {}) {
    if (!contentContainer) return;
    const items = Array.isArray(rawItems) ? rawItems : [];
    const embeddedInUnifiedPage = Boolean(options && options.embeddedInUnifiedPage);
    const groupTitle = String((options && options.groupTitle) || '').trim() || 'Describe the pictures.';
    const groupKicker = String((options && options.groupKicker) || '').trim();
    const stateKey = String((options && options.groupKey) || 'writing-picture');
    const isChineseLesson = getLessonSubject(lesson) === 'chinese';
    const targetLanguage = isChineseLesson ? 'chinese' : 'english';

    if (!items.length) {
      contentContainer.innerHTML = '';
      return;
    }

    if (!exerciseAnswersState[stateKey]) {
      exerciseAnswersState[stateKey] = {};
    }

    const resolveItemRecord = (ex, idx) => {
      const exSource = ex.isExtra ? 'extra' : 'standard';
      const stableOrder = Number(ex.order) > 0 ? Number(ex.order) : idx + 1;
      const stableId = getStableExerciseId(ex, 'writing-picture', stableOrder);
      const subKey = getExerciseSubmissionKey(exSource, stableId);
      const serverSub = myExerciseSubmissionsByKey[subKey] || null;
      const localRec = localTranslationStateByKey[subKey] || null;
      let activeRec = localRec || serverSub || null;
      if (serverSub && localRec) {
        if (serverSub.status === 'graded' || String(serverSub.updatedAt || '') >= String(localRec.updatedAt || '')) {
          activeRec = serverSub;
        }
      }
      if (activeRec && (activeRec.verdict || activeRec.status === 'graded' || activeRec.status === 'auto_graded')) {
        exerciseAnswersState[stateKey][idx + 1] = activeRec.verdict === 'correct';
      }
      return { exSource, stableId, subKey, activeRec };
    };

    const checkedCount = items.reduce((acc, ex, idx) => {
      const { activeRec } = resolveItemRecord(ex, idx);
      return acc + (activeRec ? 1 : 0);
    }, 0);

    const cardsHtml = items
      .map((ex, idx) => {
        const { exSource, stableId, subKey, activeRec } = resolveItemRecord(ex, idx);
        const keywordsText = String(ex.question || '').trim();
        const referenceAnswer = String(ex.answer || ex.correctAnswer || '').trim();
        const explanation = String(ex.explanation || '').trim();
        const imgRaw = safeStudentMediaUrl(ex.imageUrl || ex.image_url || '');
        const imgSrc = imgRaw ? backendAssetUrl(imgRaw) : '';
        const prevAnswer = activeRec ? String(activeRec.studentAnswer || '') : '';
        const placeholder = isChineseLesson
          ? 'Write a Chinese sentence describing the picture…'
          : 'Write a complete sentence describing the picture…';

        return `
          <div class="quiz-card-item lp-pic-card" data-pic-idx="${idx}" style="display:flex; flex-direction:column; gap:12px;">
            <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;">
              <span class="lp-wg-item-index">Picture ${idx + 1}</span>
              ${ex.isExtra ? '<span class="lp-wg-extra-tag">Teacher Extra</span>' : ''}
            </div>

            ${
              imgSrc
                ? `<div class="lp-wg-picture-frame">
                     <img
                       src="${escapeHTML(imgSrc)}"
                       data-lp-media-raw="${escapeHTML(imgRaw)}"
                       alt="Picture ${idx + 1} to describe"
                       class="lp-wg-picture-img"
                       loading="lazy"
                       onerror="if(window.LinguaBackend && window.LinguaBackend.tryNextMediaFallback && window.LinguaBackend.tryNextMediaFallback(this, this.getAttribute('data-lp-media-raw'))) return; this.style.display='none';"
                     />
                   </div>`
                : `<div class="lp-wg-picture-frame lp-wg-picture-frame--missing"><span>No picture uploaded for this prompt.</span></div>`
            }

            ${
              keywordsText
                ? `<div class="lp-wg-keywords-cue">
                     <span class="lp-wg-keywords-label">Keywords / Prompt:</span>
                     <span class="lp-wg-keywords-text">${escapeHTML(keywordsText)}</span>
                   </div>`
                : ''
            }

            <div>
              <label style="display:block; font-size:0.82rem; font-weight:700; margin-bottom:6px; color:var(--text-primary, #1e293b);">
                Your Sentence
              </label>
              <textarea
                rows="2"
                class="lp-open-answer-input lp-wg-pic-textarea"
                data-pic-input
                maxlength="1200"
                placeholder="${escapeHTML(placeholder)}"
              >${escapeHTML(prevAnswer)}</textarea>
            </div>

            <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
              <button
                type="button"
                class="btn btn-primary"
                data-pic-submit
                data-pic-idx="${idx}"
                data-pic-source="${escapeHTML(exSource)}"
                data-pic-id="${escapeHTML(stableId)}"
                data-pic-key="${escapeHTML(subKey)}"
                data-pic-max-pts="${escapeHTML(String(Number(ex.maxPoints) > 0 ? Number(ex.maxPoints) : 100))}"
              >${activeRec ? 'Check Again' : 'Check Sentence'}</button>
              <span data-pic-status style="font-size:0.82rem; color:var(--text-muted, #64748b);"></span>
            </div>

            <div data-pic-result>${buildTranslateResultCardHTML(activeRec, referenceAnswer, explanation, { isDescribePicture: true })}</div>
          </div>
        `;
      })
      .join('');

    const headerHtml = embeddedInUnifiedPage
      ? `
        <div class="lp-wg-section-head">
          <div class="lp-wg-section-head-main">
            ${groupKicker ? `<div class="lp-wg-section-kicker">${escapeHTML(groupKicker)}</div>` : ''}
            <h3 class="lp-wg-section-title">${escapeHTML(groupTitle)}</h3>
            <p class="lp-wg-section-desc">Look at each picture and write a complete sentence describing it. Exact matches score 100% instantly; natural descriptions are graded with AI and can be reviewed by your teacher.</p>
          </div>
          <span class="lp-wg-progress-counter" data-group-progress-pill>${checkedCount} / ${items.length} Checked</span>
        </div>
      `
      : `
        <div class="quiz-section-header" style="display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap; margin-bottom:16px;">
          <div>
            <h3 style="margin:0; font-size:1.2rem; font-weight:800;">🖼️ ${escapeHTML(groupTitle)}</h3>
            <p style="margin:4px 0 0; font-size:0.86rem; color:var(--text-muted, #64748b);">
              Look at each picture and write a complete sentence describing it.
            </p>
          </div>
          <span class="lp-wg-progress-counter" data-group-progress-pill>${checkedCount} / ${items.length} Checked</span>
        </div>
      `;

    contentContainer.innerHTML = `
      ${headerHtml}
      <div class="quiz-questions-stack" style="display:flex; flex-direction:column; gap:16px;">
        ${cardsHtml}
      </div>
    `;

    contentContainer.querySelectorAll('.lp-pic-card').forEach((card) => {
      const btn = card.querySelector('[data-pic-submit]');
      const ta = card.querySelector('[data-pic-input]');
      const statusEl = card.querySelector('[data-pic-status]');
      const resultSlot = card.querySelector('[data-pic-result]');
      if (!btn || !ta) return;
      const idx = Number(btn.getAttribute('data-pic-idx'));
      const item = items[idx];
      if (!item) return;

      const handleCheck = async () => {
        const studentAnswer = String(ta.value || '').trim();
        if (!studentAnswer) {
          if (statusEl) statusEl.textContent = 'Please write a sentence describing the picture first.';
          ta.focus();
          return;
        }
        const exSource = btn.getAttribute('data-pic-source') || 'standard';
        const stableId = btn.getAttribute('data-pic-id') || '';
        const subKey = btn.getAttribute('data-pic-key') || '';
        const maxPoints = Number(btn.getAttribute('data-pic-max-pts')) || 100;
        const referenceAnswer = String(item.answer || item.correctAnswer || '').trim();
        const acceptedAnswers = String(item.optionA || '').trim();
        const explanation = String(item.explanation || '').trim();
        const imageUrl = safeStudentMediaUrl(item.imageUrl || item.image_url || '');

        btn.disabled = true;
        const prevBtnText = btn.textContent;
        btn.textContent = 'Checking…';
        if (statusEl) statusEl.textContent = 'Checking exact match & AI image evaluation…';

        const resp = await callGradeTranslationApi({
          lessonId: lesson.id,
          lessonTitle: lesson.title || '',
          exerciseId: stableId,
          exerciseSource: exSource,
          exerciseType: 'describe-picture',
          imageUrl,
          targetLanguage,
          sourceSentence: String(item.question || '').trim(),
          referenceAnswer,
          acceptedAnswers,
          hint: '',
          studentAnswer,
          maxPoints
        });

        btn.disabled = false;
        if (!resp || !resp.success) {
          btn.textContent = prevBtnText;
          if (statusEl) statusEl.textContent = (resp && resp.error) || 'Could not grade right now. Please try again.';
          return;
        }

        const grading = resp.grading || {};
        const mergedRecord = resp.submission
          ? { ...resp.submission, warning: resp.warning || '' }
          : {
              studentAnswer,
              referenceAnswer,
              imageUrl,
              verdict: grading.verdict || 'pending',
              scorePct: grading.scorePct ?? null,
              gradingSource: grading.gradingSource || 'ai_graded',
              aiFeedback: grading.aiFeedback || '',
              aiSuggestion: grading.aiSuggestion || '',
              status: resp.aiUnavailable ? 'pending_review' : 'auto_graded',
              warning: resp.warning || '',
              updatedAt: new Date().toISOString()
            };

        localTranslationStateByKey[subKey] = mergedRecord;
        if (resp.submission) {
          myExerciseSubmissionsByKey[subKey] = resp.submission;
        }
        exerciseAnswersState[stateKey][idx + 1] = mergedRecord.verdict === 'correct';

        btn.textContent = 'Check Again';
        if (statusEl) {
          statusEl.textContent = resp.submission
            ? 'Saved to your record (teacher can review or override).'
            : 'Checked! Sign in to save grades for teacher review.';
        }
        if (resultSlot) {
          resultSlot.innerHTML = buildTranslateResultCardHTML(mergedRecord, referenceAnswer, explanation, { isDescribePicture: true });
        }
        const progressPill = contentContainer.querySelector('[data-group-progress-pill]');
        if (progressPill) {
          const doneNow = items.reduce((acc, it, i) => {
            const stableOrder = Number(it.order) > 0 ? Number(it.order) : i + 1;
            const k = getExerciseSubmissionKey(it.isExtra ? 'extra' : 'standard', getStableExerciseId(it, 'writing-picture', stableOrder));
            return acc + (localTranslationStateByKey[k] || myExerciseSubmissionsByKey[k] ? 1 : 0);
          }, 0);
          progressPill.textContent = `${doneNow} / ${items.length} Checked`;
        }
        markTabActivitySatisfied(lesson.id, 'writing');
        refreshWorkspaceTabGatingUI(lesson);
      };

      btn.onclick = handleCheck;
      ta.addEventListener('keydown', (evt) => {
        if ((evt.metaKey || evt.ctrlKey) && evt.key === 'Enter') {
          evt.preventDefault();
          void handleCheck();
        }
      });
    });

    if (window.LinguaBackend && typeof window.LinguaBackend.hydrateMediaElements === 'function') {
      window.LinguaBackend.hydrateMediaElements(contentContainer);
    }
  }

  function groupWritingExercisesForDisplay(normalizedItems) {
    const defaultTitleForType = (t) => {
      if (t === 'sentence-translate') return 'Translate the sentences below.';
      if (t === 'question-from-answer') return 'Write the questions for the given answers.';
      if (t === 'describe-picture') return 'Describe the pictures.';
      if (t === 'component-match') return 'Assemble the Chinese characters from the components below.';
      return 'Fill in the blanks below.';
    };

    const groups = [];
    const byExplicitKey = new Map();
    let lastLegacyGroup = null;

    (Array.isArray(normalizedItems) ? normalizedItems : []).forEach((item) => {
      const rawType = String(item.type || '').trim().toLowerCase();
      const normType = rawType === 'write-hanzi' || rawType === 'fill-blank' ? 'pinyin-write' : rawType;
      const gId = String(item.groupId || '').trim();
      const gTitle = String(item.groupTitle || '').trim();

      if (gId) {
        const key = `${normType}::${gId.toLowerCase()}`;
        let grp = byExplicitKey.get(key);
        if (!grp) {
          grp = {
            groupId: gId,
            type: normType,
            groupTitle: gTitle || defaultTitleForType(normType),
            items: []
          };
          byExplicitKey.set(key, grp);
          groups.push(grp);
        } else if (!grp.groupTitle && gTitle) {
          grp.groupTitle = gTitle;
        }
        grp.items.push(item);
        lastLegacyGroup = null;
      } else {
        if (lastLegacyGroup && lastLegacyGroup.type === normType) {
          lastLegacyGroup.items.push(item);
        } else {
          const grp = {
            groupId: `legacy-${normType}-${groups.length + 1}`,
            type: normType,
            groupTitle: gTitle || defaultTitleForType(normType),
            items: [item]
          };
          groups.push(grp);
          lastLegacyGroup = grp;
        }
      }
    });

    return groups;
  }

  function renderWritingSection(lesson) {
    const panel = document.getElementById('panel-writing');
    if (!panel) return;

    clearWritingAutoAdvanceTimer();
    if (isStrokeAnimating) {
      stopStrokeAnimation();
    }
    drawnStrokes = [];
    strokeScores = [];
    currentStrokePoints = [];

    const lessonEx = allExercises.filter(ex => isSameLessonId(ex.lessonId || ex.lesson_id, lesson.id));
    const extraWritingAll = getBatchExtraForSkill(lesson, 'writing');
    const isWritingQuizType = (typeVal) => {
      const t = String(typeVal || '').trim().toLowerCase();
      return (
        t === 'pinyin-write' ||
        t === 'write-hanzi' ||
        t === 'sentence-translate' ||
        t === 'question-from-answer' ||
        t === 'describe-picture' ||
        t === 'component-match'
      );
    };
    const extraWritingQuiz = extraWritingAll
      .filter((it) => {
        if (isExtraOpenAnswerItem(it)) return false;
        const t = String(it.type || '').trim().toLowerCase();
        return isWritingQuizType(t) || t === 'fill-blank';
      })
      .map(mapExtraExerciseToNormalized);
    const extraWritingOpen = extraWritingAll.filter(isExtraOpenAnswerItem);
    const standardWritingEx = lessonEx.filter((ex) => isWritingQuizType(ex.type));
    const allWritingNormalized = normalizeLessonExercises(lesson, standardWritingEx.concat(extraWritingQuiz));
    const writingGroups = groupWritingExercisesForDisplay(allWritingNormalized);

    const { adminChars, vocabChars, customChars } = getLessonWritingPools(lesson);
    const totalStrokePoolCount = adminChars.length + vocabChars.length + customChars.length;
    const isChineseLesson = getLessonSubject(lesson) === 'chinese';
    const showStrokeMode = isChineseLesson || totalStrokePoolCount > 0;
    const lessonModeKey = String(lesson.id || '');

    // Normalize legacy per-type mode strings into the unified 2-mode system ('exercises' | 'stroke')
    if (activeWritingMode !== 'stroke' && activeWritingMode !== 'exercises') {
      activeWritingMode = 'exercises';
    }
    if (activeWritingModeLessonId !== lessonModeKey) {
      activeWritingModeLessonId = lessonModeKey;
      if (!showStrokeMode) {
        activeWritingMode = 'exercises';
      } else if (totalStrokePoolCount === 0 && (writingGroups.length > 0 || extraWritingOpen.length > 0)) {
        activeWritingMode = 'exercises';
      } else {
        activeWritingMode = 'stroke';
      }
    }
    if (!showStrokeMode && activeWritingMode === 'stroke') {
      activeWritingMode = 'exercises';
    }

    const totalWritingCount = allWritingNormalized.length + extraWritingOpen.length;
    const topToggleHtml = showStrokeMode
      ? `
        <div class="lp-wg-top-toggle" role="tablist" aria-label="Writing Mode">
          <button
            type="button"
            role="tab"
            aria-selected="${activeWritingMode === 'stroke' ? 'true' : 'false'}"
            class="lp-wg-top-toggle-btn${activeWritingMode === 'stroke' ? ' is-active' : ''}"
            data-writing-mode="stroke"
          >
            <span>🖌️ Stroke Writing</span>
            <span class="lp-wg-top-toggle-count">${totalStrokePoolCount}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected="${activeWritingMode === 'exercises' ? 'true' : 'false'}"
            class="lp-wg-top-toggle-btn${activeWritingMode === 'exercises' ? ' is-active' : ''}"
            data-writing-mode="exercises"
          >
            <span>✍️ Writing Exercises</span>
            <span class="lp-wg-top-toggle-count">${totalWritingCount}</span>
          </button>
        </div>
      `
      : '';

    panel.innerHTML = `
      <div class="writing-workspace writing-workspace-single">
        ${topToggleHtml}
        <div style="width:100%; min-width:0;" id="writingModeContent"></div>
      </div>
    `;

    panel.querySelectorAll('[data-writing-mode]').forEach((btn) => {
      btn.onclick = () => {
        activeWritingMode = btn.dataset.writingMode === 'stroke' ? 'stroke' : 'exercises';
        renderWritingSection(lesson);
      };
    });

    const contentContainer = document.getElementById('writingModeContent');
    if (!contentContainer) return;

    if (activeWritingMode === 'exercises') {
      if (!writingGroups.length && !extraWritingOpen.length) {
        contentContainer.innerHTML = `
          <div class="quiz-card-item lp-wg-empty">
            <div style="font-size:2.2rem; margin-bottom:10px;" aria-hidden="true">✍️</div>
            <h3 style="margin:0 0 8px; font-size:1.18rem; font-weight:700;">No Writing Exercises Yet</h3>
            <p style="margin:0 auto; max-width:460px; font-size:0.95rem; line-height:1.6;">
              ${showStrokeMode ? 'There are currently no writing exercises for this lesson. Switch to Stroke Writing above or continue to Speaking.' : 'There are currently no writing exercises added for this lesson yet.'}
            </p>
          </div>
          <div class="writing-bottom-nav-bar" style="display: flex; justify-content: flex-end; margin-top: 28px;">
            <button type="button" class="btn btn-primary btn-lg" id="btnBottomNextToPronunciation">
              Continue to Speaking 🎤 →
            </button>
          </div>
        `;
        const btnNext = document.getElementById('btnBottomNextToPronunciation');
        if (btnNext) btnNext.onclick = () => handleWorkspaceNextTabClick('writing', 'speaking');
        refreshWorkspaceTabGatingUI(lesson);
        return;
      }

      const groupSlotsHtml = writingGroups
        .map((grp, gIdx) => `<section class="lp-wg-section" id="writingGroupSlot-${gIdx}" data-wg-type="${escapeHTML(grp.type)}"></section>`)
        .join('');

      const openExtraHtml = extraWritingOpen.length
        ? `
          <section class="lp-wg-section lp-wg-section--extra">
            <div class="lp-wg-section-head">
              <div class="lp-wg-section-head-main">
                <div class="lp-wg-section-kicker">Teacher Extra Prompts</div>
                <h3 class="lp-wg-section-title">Open Writing Practice</h3>
              </div>
              <span class="lp-wg-progress-counter">${extraWritingOpen.length} ${extraWritingOpen.length === 1 ? 'Prompt' : 'Prompts'}</span>
            </div>
            <div class="quiz-questions-stack">
              ${extraWritingOpen.map((it, idx) => buildExtraOpenAnswerCardHTML(it, 'writing', idx, '')).join('')}
            </div>
          </section>
        `
        : '';

      contentContainer.innerHTML = `
        <div class="lp-wg-stack">
          ${groupSlotsHtml}
          ${openExtraHtml}
        </div>
        <div class="writing-bottom-nav-bar" style="display: flex; justify-content: flex-end; margin-top: 28px;">
          <button type="button" class="btn btn-primary btn-lg" id="btnBottomNextToPronunciation">
            Continue to Speaking 🎤 →
          </button>
        </div>
      `;

      const typeLabelMap = {
        'pinyin-write': 'Fill in Blank',
        'sentence-translate': 'Translate the Sentence',
        'question-from-answer': 'Write the Questions',
        'describe-picture': 'Describe the Pictures',
        'component-match': 'Component Assembly'
      };

      writingGroups.forEach((grp, gIdx) => {
        const slotId = `writingGroupSlot-${gIdx}`;
        const slotEl = document.getElementById(slotId);
        if (!slotEl) return;
        const partPrefix = writingGroups.length > 1 ? `Part ${gIdx + 1} • ` : '';
        const kicker = `${partPrefix}${typeLabelMap[grp.type] || 'Writing Exercise'}`;

        if (grp.type === 'sentence-translate') {
          renderSentenceTranslateSection(slotEl, lesson, grp.items, {
            embeddedInUnifiedPage: true,
            groupTitle: grp.groupTitle,
            groupKicker: kicker,
            groupKey: `writing-translate-${gIdx}`
          });
        } else if (grp.type === 'question-from-answer') {
          renderQuestionFromAnswerSection(slotEl, lesson, grp.items, {
            embeddedInUnifiedPage: true,
            groupTitle: grp.groupTitle,
            groupKicker: kicker,
            groupKey: `writing-qfa-${gIdx}`
          });
        } else if (grp.type === 'describe-picture') {
          renderDescribePictureSection(slotEl, lesson, grp.items, {
            embeddedInUnifiedPage: true,
            groupTitle: grp.groupTitle,
            groupKicker: kicker,
            groupKey: `writing-picture-${gIdx}`
          });
        } else {
          renderQuizSectionIntoPanel({
            panelId: slotId,
            sectionKey: `writing-grp-${gIdx}`,
            heading: grp.groupTitle,
            groupKicker: kicker,
            embeddedInUnifiedPage: true,
            resetBtnId: `btnResetWritingGrp-${gIdx}`,
            nextBtnId: '',
            nextBtnLabel: '',
            nextTab: 'speaking',
            exercisesList: grp.items,
            lesson
          });
        }
      });

      bindOpenAnswerCards(contentContainer, lesson);
      contentContainer.querySelectorAll('.quiz-tts-btn:not([data-listen-play])').forEach((btn) => {
        if (!btn.onclick) {
          btn.onclick = () => {
            const txt = btn.getAttribute('data-speak-text');
            if (txt) speakChinese(txt);
          };
        }
      });
      if (window.LinguaBackend && typeof window.LinguaBackend.hydrateMediaElements === 'function') {
        window.LinguaBackend.hydrateMediaElements(contentContainer);
      }

      const btnNext = document.getElementById('btnBottomNextToPronunciation');
      if (btnNext) btnNext.onclick = () => handleWorkspaceNextTabClick('writing', 'speaking');
      refreshWorkspaceTabGatingUI(lesson);
      return;
    }

    // Default: 'stroke' mode — smart fallback across Admin Focus -> Lesson Vocab -> Custom Words
    if (activeWritingSource === 'admin' && !adminChars.length) {
      activeWritingSource = vocabChars.length ? 'vocab' : 'custom';
      activeWritingCharIndex = 0;
    } else if (activeWritingSource === 'vocab' && !vocabChars.length) {
      activeWritingSource = adminChars.length ? 'admin' : 'custom';
      activeWritingCharIndex = 0;
    }

    const chars =
      activeWritingSource === 'vocab'
        ? vocabChars
        : activeWritingSource === 'custom'
        ? customChars
        : adminChars;

    const sourceToolbarHtml = `
      <div class="writing-source-toolbar">
        <div class="writing-source-tabs" role="tablist" aria-label="Writing Word Sources">
          <button type="button" role="tab" aria-selected="${activeWritingSource === 'admin' ? 'true' : 'false'}" class="writing-source-tab ${activeWritingSource === 'admin' ? 'active' : ''}" data-writing-source="admin">
            Focus Words (${adminChars.length})
          </button>
          <button type="button" role="tab" aria-selected="${activeWritingSource === 'vocab' ? 'true' : 'false'}" class="writing-source-tab ${activeWritingSource === 'vocab' ? 'active' : ''}" data-writing-source="vocab">
            Lesson Vocab (${vocabChars.length})
          </button>
          <button type="button" role="tab" aria-selected="${activeWritingSource === 'custom' ? 'true' : 'false'}" class="writing-source-tab ${activeWritingSource === 'custom' ? 'active' : ''}" data-writing-source="custom">
            Custom Words (${customChars.length})
          </button>
        </div>
        <form class="writing-custom-form" id="customWritingWordForm" autocomplete="off">
          <input type="text" id="customWritingWordInput" class="writing-custom-input" maxlength="24" placeholder="Enter Chinese word(s), e.g. 你好, 出租车" aria-label="Custom Chinese word or phrase to practice" />
          <button type="submit" class="btn-canvas-action writing-custom-submit" id="btnPracticeCustomWord">
            Practice Word
          </button>
        </form>
      </div>
      ${writingCustomInputNotice ? `<div class="writing-custom-notice" id="customWritingWordNotice" role="alert">${escapeHTML(writingCustomInputNotice)}</div>` : ''}
    `;

    const bindSourceAndCustomHandlers = () => {
      contentContainer.querySelectorAll('[data-writing-source]').forEach(btn => {
        btn.onclick = () => {
          const nextSource = btn.dataset.writingSource || 'admin';
          if (nextSource !== activeWritingSource) {
            clearWritingAutoAdvanceTimer();
            activeWritingSource = nextSource;
            activeWritingCharIndex = 0;
            activeWritingGlyphIndex = 0;
            activeWordSlotScores = {};
            activeWritingWordKey = '';
            practiceAllWritingSequence = false;
            writingCustomInputNotice = '';
            renderWritingSection(lesson);
          }
        };
      });

      const customForm = document.getElementById('customWritingWordForm');
      const customInput = document.getElementById('customWritingWordInput');
      if (customForm && customInput) {
        customForm.onsubmit = (evt) => {
          evt.preventDefault();
          const rawVal = String(customInput.value || '').trim();
          const tokens = splitWritingWordTokens(rawVal);
          if (!tokens.length) {
            writingCustomInputNotice = 'Please enter at least one Chinese character (Hanzi), for example 你好 or 你好, 出租车.';
            renderWritingSection(lesson);
            const focusEl = document.getElementById('customWritingWordInput');
            if (focusEl) focusEl.focus();
            return;
          }
          const cleanWord = tokens.map(t => t.wordText).join(' · ');
          writingCustomInputNotice = '';
          const currentList = getCustomWordsForLesson(lesson.id).slice();
          let existingIdx = currentList.findIndex(item => item && String(item.character || '').trim() === cleanWord);
          if (existingIdx < 0) {
            currentList.push({
              lessonId: lesson.id || '',
              order: currentList.length + 1,
              character: cleanWord,
              pinyin: buildWordAutoPinyin(cleanWord),
              meaning: tokens.length >= 2 ? 'Custom multi-word sequence' : 'Custom practice word',
              strokeCount: 0,
              radical: '',
              strokeOrderSteps: '',
              source: 'custom'
            });
            saveCustomWordsForLesson(lesson.id, currentList);
            existingIdx = currentList.length - 1;
          }
          activeWritingSource = 'custom';
          activeWritingCharIndex = existingIdx;
          activeWritingGlyphIndex = 0;
          activeWordSlotScores = {};
          activeWritingWordKey = '';
          practiceAllWritingSequence = false;
          renderWritingSection(lesson);
        };
      }
    };

    if (!chars.length) {
      activeWritingSlotQueue = [];
      contentContainer.innerHTML = `
        <div class="writing-workspace">
          ${sourceToolbarHtml}
          <div class="quiz-card-item" style="text-align:center; padding:44px 24px; background:#f8fafc; border:1px dashed #cbd5e1; border-radius:16px;">
            <div style="font-size:2.2rem; margin-bottom:10px;" aria-hidden="true">🖌️</div>
            <h3 style="margin:0 0 8px; font-size:1.18rem; font-weight:700; color:#1e293b;">${
              activeWritingSource === 'custom' ? 'No Custom Words Added Yet' : 'No Writing Words in This List'
            }</h3>
            <p style="margin:0 auto; max-width:480px; color:#64748b; font-size:0.95rem; line-height:1.6;">
              ${
                activeWritingSource === 'custom'
                  ? 'Type one or multiple Chinese words above (e.g. 你好 or 你好, 出租车) and click Practice Word.'
                  : 'Switch to Lesson Vocab above or enter any custom Chinese word in the box above to start practicing stroke order.'
              }
            </p>
          </div>
          <div class="writing-bottom-nav-bar" style="display: flex; justify-content: flex-end; margin-top: 28px;">
            <button type="button" class="btn btn-primary btn-lg" id="btnBottomNextToPronunciation">
              Continue to Speaking 🎤 →
            </button>
          </div>
        </div>
      `;
      bindSourceAndCustomHandlers();
      const bottomNextPronBtnEmpty = document.getElementById('btnBottomNextToPronunciation');
      if (bottomNextPronBtnEmpty) {
        bottomNextPronBtnEmpty.onclick = () => handleWorkspaceNextTabClick('writing', 'speaking');
      }
      refreshWorkspaceTabGatingUI(lesson);
      return;
    }

    if (activeWritingCharIndex >= chars.length) {
      activeWritingCharIndex = 0;
    }
    const currentWord = chars[activeWritingCharIndex] || chars[0];
    const slotQueue = buildWritingSlotQueue(chars, activeWritingCharIndex, practiceAllWritingSequence);
    activeWritingSlotQueue = slotQueue;

    const wordKey = practiceAllWritingSequence
      ? `${String(lesson.id || '')}::${activeWritingSource}::ALL_SEQ::${chars.map(c => c.character).join('|')}`
      : `${String(lesson.id || '')}::${activeWritingSource}::${currentWord.character}::${activeWritingCharIndex}`;
    if (wordKey !== activeWritingWordKey) {
      activeWritingWordKey = wordKey;
      activeWritingGlyphIndex = 0;
      activeWordSlotScores = {};
    }
    if (activeWritingGlyphIndex >= slotQueue.length || activeWritingGlyphIndex < 0) {
      activeWritingGlyphIndex = 0;
    }

    const activeSlot = slotQueue[activeWritingGlyphIndex] || {
      glyph: '早',
      wordText: currentWord.character,
      wordGlyphs: extractHanziGlyphs(currentWord.character),
      wordPinyin: currentWord.pinyin || '',
      wordMeaning: currentWord.meaning || '',
      radical: currentWord.radical || '',
      strokeCount: currentWord.strokeCount || 6,
      strokeOrderSteps: currentWord.strokeOrderSteps || '',
      audioUrl: currentWord.audioUrl || '',
      wordIndexInQueue: 0,
      glyphIndexInWord: 0,
      totalGlyphsInWord: 1,
      sourceItemIndex: activeWritingCharIndex
    };

    const activeGlyph = activeSlot.glyph || '早';
    const isSequenceMulti = slotQueue.length >= 2;
    const activeWordGlyphs = activeSlot.wordGlyphs && activeSlot.wordGlyphs.length ? activeSlot.wordGlyphs : [activeGlyph];
    const isActiveWordMultiChar = activeWordGlyphs.length >= 2;
    const ruleInfo = getCharacterStrokeRule(activeGlyph);
    const activeSlotPinyin = getWritingSlotPinyin(activeGlyph, activeSlot.wordPinyin, activeSlot.glyphIndexInWord);

    // Map per-word slot scores onto the active word's character positions so hero highlight shows ✓ done glyphs cleanly
    const activeWordSlotMap = {};
    slotQueue.forEach((sq, qIdx) => {
      if (sq.wordIndexInQueue === activeSlot.wordIndexInQueue && activeWordSlotScores[qIdx]) {
        activeWordSlotMap[sq.glyphIndexInWord] = activeWordSlotScores[qIdx];
      }
    });

    const currentChar = {
      ...currentWord,
      word: activeSlot.wordText,
      sessionTitle: practiceAllWritingSequence ? `All ${chars.length} Words` : currentWord.character,
      character: activeGlyph,
      activeGlyphIndex: activeWritingGlyphIndex,
      totalGlyphs: slotQueue.length,
      glyphs: slotQueue.map(s => s.glyph),
      glyphPinyin: activeSlotPinyin,
      strokeCount: isActiveWordMultiChar ? 0 : activeSlot.strokeCount,
      strokeOrderSteps: isActiveWordMultiChar ? ruleInfo.steps : (activeSlot.strokeOrderSteps || ruleInfo.steps),
      resolvedStrokeCount: glyphStrokeCounts[activeGlyph] || (isActiveWordMultiChar ? 0 : currentWord.resolvedStrokeCount)
    };

    activeWritingWord = currentWord;
    activeWritingChar = currentChar;
    activeWritingLesson = lesson;
    activeWritingChars = chars;

    // Background preload next 2 characters in sequence for instant transitions
    if (slotQueue[activeWritingGlyphIndex + 1]) {
      preloadHanziCharData(slotQueue[activeWritingGlyphIndex + 1].glyph);
    }
    if (slotQueue[activeWritingGlyphIndex + 2]) {
      preloadHanziCharData(slotQueue[activeWritingGlyphIndex + 2].glyph);
    }

    const initialVectors = getCharacterStrokeVectors(currentChar);
    const initialStrokeCount = getAuthoritativeStrokeCount(currentChar, initialVectors);
    const completedSlotsCount = slotQueue.reduce((sum, _, idx) => sum + (activeWordSlotScores[idx]?.completed ? 1 : 0), 0);
    const wordDisplayLen = activeWordGlyphs.length;
    const giantDisplaySizeClass =
      wordDisplayLen >= 4 ? 'is-word-long' : wordDisplayLen === 3 ? 'is-word-3' : wordDisplayLen === 2 ? 'is-word-2' : '';

    contentContainer.innerHTML = `
      <div class="writing-workspace">
        ${sourceToolbarHtml}

        <div class="writing-char-picker">
          <span class="writing-char-picker-label">Select ${activeWritingSource === 'vocab' ? 'Word' : 'Character / Word'} to Practice:</span>
          ${chars.map((c, i) => {
            const cGlyphs = extractHanziGlyphs(c.character);
            const isMulti = cGlyphs.length >= 2;
            const isActiveChip = practiceAllWritingSequence
              ? i === activeSlot.sourceItemIndex
              : i === activeWritingCharIndex;
            return `
              <button type="button" class="writing-char-chip chinese-kaiti ${isMulti ? 'is-multi-char' : ''} ${isActiveChip ? 'active' : ''}" data-index="${i}" title="${escapeHTML(c.pinyin ? `${c.pinyin}${c.meaning ? ` · ${c.meaning}` : ''}` : c.meaning || '')}" style="font-family: 'KaiTi', 'STKaiti', '楷体', 'Kaiti SC', 'Ma Shan Zheng', serif;">
                <span class="chinese-kaiti" style="font-family: 'KaiTi', 'STKaiti', '楷体', 'Kaiti SC', 'Ma Shan Zheng', serif; font-size: ${isMulti ? '1.18rem' : '1.45rem'};">${escapeHTML(c.character)}</span>
              </button>
            `;
          }).join('')}
          ${
            chars.length >= 2
              ? `<button type="button" class="writing-sequence-toggle ${practiceAllWritingSequence ? 'active' : ''}" id="btnToggleWritingSequence" title="Automatically advance through every character across all words in this list before grading">${
                  practiceAllWritingSequence ? '✓ All-Words Sequence (On)' : '↻ Practice All in Sequence'
                }</button>`
              : ''
          }
          ${
            activeWritingSource === 'custom'
              ? `<button type="button" class="btn-canvas-action writing-remove-custom-btn" id="btnRemoveCustomWord" title="Remove selected custom word">Remove Word</button>`
              : ''
          }
        </div>

        ${
          isSequenceMulti
            ? `
          <div class="writing-word-slots-bar" id="writingWordSlotsBar">
            <div class="writing-word-slots-meta">
              <span>${practiceAllWritingSequence ? 'All-Words Sequence' : 'Word Sequence'}</span>
              <span aria-hidden="true">·</span>
              <span style="font-variant-numeric: tabular-nums;">Character ${activeWritingGlyphIndex + 1} of ${slotQueue.length}</span>
              <span aria-hidden="true">·</span>
              <span style="font-variant-numeric: tabular-nums;">${completedSlotsCount}/${slotQueue.length} Done</span>
            </div>
            <div class="writing-word-slots-row">
              ${slotQueue
                .map((sq, qIdx) => {
                  const slotData = activeWordSlotScores[qIdx];
                  const isSlotDone = Boolean(slotData && slotData.completed);
                  const isSlotActive = qIdx === activeWritingGlyphIndex;
                  const stateLabel = isSlotDone ? `✓ ${slotData.score}%` : isSlotActive ? 'Writing' : 'Next';
                  return `${sq.isNewWordBoundary ? '<span class="writing-slot-word-sep" aria-hidden="true">·</span>' : ''}
                    <button type="button" class="writing-glyph-slot ${isSlotActive ? 'active' : ''} ${isSlotDone ? 'is-done' : ''}" data-glyph-index="${qIdx}" title="${escapeHTML(sq.wordText)}${sq.wordPinyin ? ` (${escapeHTML(sq.wordPinyin)})` : ''}">
                      <span class="writing-glyph-slot-num">${qIdx + 1}.</span>
                      <span class="writing-glyph-slot-char chinese-kaiti" style="font-family: 'KaiTi', 'STKaiti', '楷体', 'Kaiti SC', 'Ma Shan Zheng', serif;">${escapeHTML(sq.glyph)}</span>
                      <span class="writing-glyph-slot-status">${escapeHTML(stateLabel)}</span>
                    </button>
                  `;
                })
                .join('')}
            </div>
          </div>
        `
            : ''
        }

        <div class="writing-stage-grid">
          <!-- Left Column: Character Breakdown & Stroke Rules -->
          <div class="writing-info-col">
            <div class="writing-character-hero-card">
              <div class="char-giant-display ${giantDisplaySizeClass} chinese-kaiti" id="charBigDisplay" style="font-family: 'KaiTi', 'STKaiti', '楷体', 'Kaiti SC', 'Ma Shan Zheng', serif;">${renderHeroWordDisplay(activeSlot.wordText, activeWordGlyphs, activeSlot.glyphIndexInWord, activeWordSlotMap)}</div>
              ${activeSlot.wordPinyin ? `<div class="char-pinyin-badge" id="charPinyinDisplay">${escapeHTML(activeSlot.wordPinyin)}</div>` : ''}
              ${activeSlot.wordMeaning ? `<div class="char-meaning-badge" id="charMeaningDisplay">"${escapeHTML(activeSlot.wordMeaning)}"</div>` : ''}
              
              <div class="char-meta-row writing-meta-strip">
                <span class="writing-meta-item" id="charStrokeCountDisplay" style="font-variant-numeric: tabular-nums;">✏️ ${initialStrokeCount} Strokes${isSequenceMulti ? ` (${escapeHTML(activeGlyph)})` : ''}</span>
                ${
                  isActiveWordMultiChar || practiceAllWritingSequence
                    ? `<span aria-hidden="true">·</span><span class="writing-meta-item">Active: <strong class="chinese-kaiti" style="font-family: 'KaiTi', 'STKaiti', '楷体', serif;">${escapeHTML(activeGlyph)}</strong>${activeSlotPinyin ? ` (${escapeHTML(activeSlotPinyin)})` : ''}</span>`
                    : ''
                }
                ${
                  !isActiveWordMultiChar && activeSlot.radical
                    ? `<span aria-hidden="true">·</span><span class="writing-meta-item" id="charRadicalDisplay">Radical: <span class="chinese-kaiti" style="font-family: 'KaiTi', 'STKaiti', '楷体', 'Kaiti SC', 'Ma Shan Zheng', serif; font-size: 1.12em; font-weight: bold;">${escapeHTML(activeSlot.radical)}</span></span>`
                    : ''
                }
                ${activeSlot.audioUrl || activeSlot.wordText || activeGlyph ? `<button type="button" class="btn-canvas-action" id="btnSpeakWritingChar">🔊 Pronounce</button>` : ''}
              </div>
            </div>

            <div class="stroke-steps-card">
              <div class="stroke-rule-header-row">
                <span class="stroke-rule-badge-pill">📌 ${isSequenceMulti ? `Rule (${escapeHTML(activeGlyph)}):` : 'Rule:'} <span class="chinese-kaiti" style="font-family: 'KaiTi', 'STKaiti', '楷体', serif;">${escapeHTML(ruleInfo.name)}</span></span>
                <button type="button" class="btn-stroke-rules-trigger" id="btnOpenStrokeRulesModal">
                  📜 All 7 Rules
                </button>
              </div>

              <div class="stroke-rule-explanation chinese-kaiti-block" style="font-family: 'KaiTi', 'STKaiti', '楷体', 'Kaiti SC', 'Ma Shan Zheng', serif;">
                ${wrapChineseInKaiti(ruleInfo.explanation)}
              </div>

              <h4 style="margin-top: 10px; margin-bottom: 6px; font-size: 0.88rem; color: #1e293b;">
                🖌️ Stroke-by-Stroke Sequence${isSequenceMulti ? ` — <span class="chinese-kaiti" style="font-family: 'KaiTi', 'STKaiti', '楷体', serif;">${escapeHTML(activeGlyph)}</span>` : ''}
              </h4>
              <div class="stroke-steps-wrapper chinese-kaiti-block" style="font-family: 'KaiTi', 'STKaiti', '楷体', 'Kaiti SC', 'Ma Shan Zheng', serif; background: #fff7ed; border: 1.5px solid #fed7aa; border-radius: 12px; padding: 12px 14px; margin-top: 6px;">
                <p class="stroke-steps-text chinese-kaiti" id="charStepsDisplay" style="font-family: 'KaiTi', 'STKaiti', '楷体', 'Kaiti SC', 'Ma Shan Zheng', serif; margin: 0; color: #1e293b; font-size: 0.98rem; line-height: 1.75; font-weight: 600;">
                  ${wrapChineseInKaiti(currentChar.strokeOrderSteps || ruleInfo.steps)}
                </p>
              </div>
            </div>
          </div>

          <!-- Right Column: Interactive Mi-Zi-Ge (米字格) Canvas & Stroke Order Indicator -->
          <div class="writing-canvas-col">
            <div class="stroke-order-indicator-bar" id="strokeOrderStepBar" role="status" aria-live="polite">
              <div class="stroke-order-bar-top">
                <span class="stroke-order-step-badge" id="strokeStepBadge">${isSequenceMulti ? `Char ${activeWritingGlyphIndex + 1}/${slotQueue.length} · ` : ''}Stroke 1 / ${initialStrokeCount}</span>
                <span class="stroke-order-step-rule" id="strokeStepRuleTag">Strict Sequence Mode</span>
              </div>
              <div class="stroke-order-hint-line" id="strokeOrderHintText">Follow stroke-by-stroke sequence</div>
            </div>

            <div class="stroke-live-scores-row" id="strokeLiveScoresRow">
              <span style="font-size: 0.8rem; color: #a8a29e; font-style: italic;">Draw strokes step-by-step in exact sequence</span>
            </div>

            <div class="canvas-mizige-box" id="canvasContainer">
              <div class="canvas-grid-lines"></div>
              <div id="hanziWriterTarget" style="position: absolute; inset: 0; z-index: 3; pointer-events: none;"></div>
              <canvas id="strokeDrawCanvas" width="320" height="320" style="z-index: 10; pointer-events: auto; touch-action: none; position: absolute; inset: 0; cursor: crosshair;"></canvas>
            </div>

            <div class="canvas-toolbar">
              <button type="button" class="btn-canvas-action" id="btnAnimateStroke" style="background: #0284c7; color: #ffffff; border-color: #0284c7;">
                ▶️ Stroke Animation
              </button>
              <button type="button" class="btn-canvas-action" id="btnGradeWriting">
                ✨ ${isSequenceMulti ? 'Grade Sequence' : 'Grade Writing'}
              </button>
              <button type="button" class="btn-canvas-action" id="btnClearCanvas">
                🧹 Clear
              </button>
              ${
                isSequenceMulti
                  ? `<button type="button" class="btn-canvas-action" id="btnResetWordWriting" title="Restart sequence from character 1">↺ Reset All</button>`
                  : ''
              }
              <button type="button" class="btn-canvas-action" id="btnToggleGhostChar">
                ${showGhostChar ? '👁️ Hide Guide' : '👁️ Show Guide'}
              </button>
            </div>
          </div>
        </div>

        <div class="writing-bottom-nav-bar" style="display: flex; justify-content: flex-end; margin-top: 32px;">
          <button type="button" class="btn btn-primary btn-lg" id="btnBottomNextToPronunciation">
            Continue to Speaking 🎤 →
          </button>
        </div>
      </div>
    `;

    bindSourceAndCustomHandlers();

    // Word selector chips
    contentContainer.querySelectorAll('.writing-char-chip').forEach(btn => {
      btn.onclick = () => {
        clearWritingAutoAdvanceTimer();
        const nextItemIdx = parseInt(btn.dataset.index, 10) || 0;
        if (practiceAllWritingSequence) {
          const jumpQueueIdx = slotQueue.findIndex(sq => sq.sourceItemIndex === nextItemIdx);
          if (jumpQueueIdx >= 0) {
            activeWritingGlyphIndex = jumpQueueIdx;
            renderWritingSection(lesson);
            return;
          }
        }
        activeWritingCharIndex = nextItemIdx;
        activeWritingGlyphIndex = 0;
        activeWordSlotScores = {};
        activeWritingWordKey = '';
        renderWritingSection(lesson);
      };
    });

    const seqToggleBtn = document.getElementById('btnToggleWritingSequence');
    if (seqToggleBtn) {
      seqToggleBtn.onclick = () => {
        clearWritingAutoAdvanceTimer();
        practiceAllWritingSequence = !practiceAllWritingSequence;
        activeWritingGlyphIndex = 0;
        activeWordSlotScores = {};
        activeWritingWordKey = '';
        renderWritingSection(lesson);
      };
    }

    // Character slot tabs within the sequence
    contentContainer.querySelectorAll('.writing-glyph-slot').forEach(btn => {
      btn.onclick = () => {
        clearWritingAutoAdvanceTimer();
        const nextGlyphIdx = parseInt(btn.dataset.glyphIndex, 10) || 0;
        if (nextGlyphIdx !== activeWritingGlyphIndex) {
          activeWritingGlyphIndex = nextGlyphIdx;
          renderWritingSection(lesson);
        }
      };
    });

    const removeCustomBtn = document.getElementById('btnRemoveCustomWord');
    if (removeCustomBtn && activeWritingSource === 'custom') {
      removeCustomBtn.onclick = () => {
        clearWritingAutoAdvanceTimer();
        const list = getCustomWordsForLesson(lesson.id).slice();
        list.splice(activeWritingCharIndex, 1);
        saveCustomWordsForLesson(lesson.id, list);
        activeWritingCharIndex = Math.max(0, activeWritingCharIndex - 1);
        activeWritingGlyphIndex = 0;
        activeWordSlotScores = {};
        activeWritingWordKey = '';
        renderWritingSection(lesson);
      };
    }

    const openRulesBtn = document.getElementById('btnOpenStrokeRulesModal');
    if (openRulesBtn) {
      openRulesBtn.onclick = () => openStrokeRulesModal();
    }

    const speakCharBtn = document.getElementById('btnSpeakWritingChar');
    const writingCharAudioUrl = String(activeSlot.audioUrl || '').trim();
    const writingCharSpeakText = String(activeSlot.wordText || activeGlyph || '').trim();
    if (speakCharBtn && (writingCharAudioUrl || writingCharSpeakText)) {
      speakCharBtn.onclick = () => {
        playUploadedAudioUrl(writingCharAudioUrl, 1.0, null, writingCharSpeakText);
      };
    }

    const clearBtn = document.getElementById('btnClearCanvas');
    if (clearBtn) {
      clearBtn.onclick = () => clearCanvas(currentChar);
    }

    const resetWordBtn = document.getElementById('btnResetWordWriting');
    if (resetWordBtn) {
      resetWordBtn.onclick = () => {
        clearWritingAutoAdvanceTimer();
        activeWordSlotScores = {};
        activeWritingGlyphIndex = 0;
        renderWritingSection(lesson);
      };
    }

    const animateBtn = document.getElementById('btnAnimateStroke');
    if (animateBtn) {
      animateBtn.onclick = () => {
        playStrokeAnimation(currentChar);
      };
    }

    const toggleGhostBtn = document.getElementById('btnToggleGhostChar');
    if (toggleGhostBtn) {
      toggleGhostBtn.onclick = () => {
        showGhostChar = !showGhostChar;
        const hwTarget = document.getElementById('hanziWriterTarget');
        const fallbackGhost = hwTarget ? hwTarget.querySelector('.fallback-ghost-char') : null;
        if (fallbackGhost) {
          fallbackGhost.classList.toggle('hidden', !showGhostChar);
        }
        if (currentHanziWriter && typeof currentHanziWriter.showOutline === 'function') {
          if (showGhostChar) {
            currentHanziWriter.showOutline();
          } else {
            currentHanziWriter.hideOutline();
          }
        } else if (hwTarget && !fallbackGhost) {
          hwTarget.classList.toggle('hidden', !showGhostChar);
        }
        toggleGhostBtn.textContent = showGhostChar ? '👁️ Hide Guide' : '👁️ Show Guide';
      };
    }

    const gradeBtn = document.getElementById('btnGradeWriting');
    if (gradeBtn) {
      gradeBtn.onclick = () => openPracticeResultModal(currentWord, lesson, chars);
    }

    const bottomNextPronBtn = document.getElementById('btnBottomNextToPronunciation');
    if (bottomNextPronBtn) {
      bottomNextPronBtn.onclick = () => handleWorkspaceNextTabClick('writing', 'speaking');
    }

    initWritingCanvas(currentChar, lesson, chars);
    refreshWorkspaceTabGatingUI(lesson);
  }

  // --- STROKE ANIMATION CONTROLLER (Dual Engine: HanziWriter SVG + 2D Vector Canvas) ---
  let isStrokeAnimating = false;
  let strokeAnimToken = 0;

  function playStrokeAnimation(currentChar) {
    if (isStrokeAnimating) {
      stopStrokeAnimation();
      return;
    }

    isStrokeAnimating = true;
    const currentToken = ++strokeAnimToken;

    const animateBtn = document.getElementById('btnAnimateStroke');
    if (animateBtn) {
      animateBtn.textContent = '⏸ Pause';
      animateBtn.style.background = '#dc2626';
      animateBtn.style.borderColor = '#dc2626';
    }

    const stepBadge = document.getElementById('strokeStepBadge');
    const stepHint = document.getElementById('strokeOrderHintText');
    if (stepBadge) stepBadge.textContent = '▶ Animating...';

    // Clear canvas user strokes so animation is crystal clear
    clearCanvasSurface();
    drawnStrokes = [];
    strokeScores = [];
    currentStrokePoints = [];
    consecutiveMistakesOnStep = 0;

    // Ensure HanziWriter element is visible
    const hwTarget = document.getElementById('hanziWriterTarget');
    if (hwTarget) hwTarget.classList.remove('hidden');

    let hanziAnimationSuccess = false;

    if (currentHanziWriter && typeof currentHanziWriter.animateCharacter === 'function') {
      try {
        if (typeof currentHanziWriter.cancelQuiz === 'function') {
          try { currentHanziWriter.cancelQuiz(); } catch (e) {}
        }
        if (typeof currentHanziWriter.showOutline === 'function') {
          try { currentHanziWriter.showOutline(); } catch (e) {}
        }
        const animPromise = currentHanziWriter.animateCharacter({
          strokeAnimationSpeed: 1.1,
          delayBetweenStrokes: 280,
          onComplete: () => {
            if (currentToken !== strokeAnimToken) return;
            finishStrokeAnimation(stepBadge, stepHint, animateBtn);
          }
        });

        if (animPromise && typeof animPromise.catch === 'function') {
          animPromise.catch(err => {
            console.warn('HanziWriter animateCharacter promise rejected, using vector fallback:', err);
            runCanvasStrokeVectorAnimation(currentChar, currentToken, () => {
              if (currentToken !== strokeAnimToken) return;
              finishStrokeAnimation(stepBadge, stepHint, animateBtn);
            });
          });
        }
        hanziAnimationSuccess = true;

        // Sync live step badges during animation
        const vectors = getCharacterStrokeVectors(currentChar);
        const total = getAuthoritativeStrokeCount(currentChar, vectors);
        let currentStrokeStep = 0;
        const stepInterval = setInterval(() => {
          if (currentToken !== strokeAnimToken || !isStrokeAnimating) {
            clearInterval(stepInterval);
            return;
          }
          currentStrokeStep++;
          if (currentStrokeStep <= total) {
            if (stepBadge) stepBadge.textContent = `Stroke ${currentStrokeStep} / ${total}`;
            const v = vectors[currentStrokeStep - 1];
            if (stepHint && v && v.label) {
              stepHint.innerHTML = `Drawing: <strong class="chinese-kaiti" style="font-family: 'KaiTi', '楷体', serif; color: #ea580c;">${escapeHTML(v.label)}</strong>`;
            }
            if (window.LinguaAudio) window.LinguaAudio.playTone(1, 0.1);
          } else {
            clearInterval(stepInterval);
          }
        }, 550);
      } catch (err) {
        console.warn('HanziWriter animation fallback triggered:', err);
        hanziAnimationSuccess = false;
      }
    }

    // Canvas Vector Fallback if HanziWriter is offline or pending
    if (!hanziAnimationSuccess) {
      runCanvasStrokeVectorAnimation(currentChar, currentToken, () => {
        if (currentToken !== strokeAnimToken) return;
        finishStrokeAnimation(stepBadge, stepHint, animateBtn);
      });
    }
  }

  function finishStrokeAnimation(stepBadge, stepHint, animateBtn) {
    isStrokeAnimating = false;
    if (animateBtn) {
      animateBtn.textContent = '▶️ Stroke Animation';
      animateBtn.style.background = '#0284c7';
      animateBtn.style.borderColor = '#0284c7';
    }
    if (currentHanziWriter) {
      try {
        if (typeof currentHanziWriter.hideCharacter === 'function') {
          currentHanziWriter.hideCharacter({ duration: 150 });
        }
        if (!showGhostChar && typeof currentHanziWriter.hideOutline === 'function') {
          currentHanziWriter.hideOutline({ duration: 150 });
        }
      } catch (e) {}
    }
    if (activeWritingChar) {
      startStrokeWriting(activeWritingChar, activeWritingLesson, activeWritingChars);
    }
  }

  function stopStrokeAnimation() {
    isStrokeAnimating = false;
    strokeAnimToken++;
    if (currentHanziWriter && typeof currentHanziWriter.pauseAnimation === 'function') {
      try {
        currentHanziWriter.pauseAnimation();
      } catch (e) {}
    }
    const animateBtn = document.getElementById('btnAnimateStroke');
    if (animateBtn) {
      animateBtn.textContent = '▶️ Stroke Animation';
      animateBtn.style.background = '#0284c7';
      animateBtn.style.borderColor = '#0284c7';
    }
    const stepBadge = document.getElementById('strokeStepBadge');
    if (stepBadge) stepBadge.textContent = 'Animation Paused';
  }

  // Pure 2D HTML5 Canvas Vector Stroke Order Animator
  function runCanvasStrokeVectorAnimation(currentChar, token, onComplete) {
    if (!canvas || !ctx) {
      if (onComplete) onComplete();
      return;
    }

    const vectors = getCharacterStrokeVectors(currentChar);
    const total = vectors.length || 4;
    let strokeIdx = 0;

    function animateSingleVector() {
      if (token !== strokeAnimToken || !isStrokeAnimating) return;

      if (strokeIdx >= total) {
        if (onComplete) onComplete();
        return;
      }

      const vec = vectors[strokeIdx];
      const stepBadge = document.getElementById('strokeStepBadge');
      const stepHint = document.getElementById('strokeOrderHintText');
      if (stepBadge) stepBadge.textContent = `Stroke ${strokeIdx + 1} / ${total}`;
      if (stepHint && vec.label) {
        stepHint.innerHTML = `Drawing: <strong class="chinese-kaiti" style="font-family: 'KaiTi', '楷体', serif; color: #ea580c;">${escapeHTML(vec.label)}</strong>`;
      }

      if (window.LinguaAudio) window.LinguaAudio.playTone(1, 0.12);

      const p1 = { x: vec.x1, y: vec.y1 };
      const p2 = vec.x3 !== undefined ? { x: vec.x2, y: vec.y2 } : { x: vec.x2, y: vec.y2 };
      const p3 = vec.x3 !== undefined ? { x: vec.x3, y: vec.y3 } : null;

      let progress = 0;
      const startTime = performance.now();
      const duration = 400; // ms

      function step(now) {
        if (token !== strokeAnimToken || !isStrokeAnimating) return;

        progress = Math.min(1, (now - startTime) / duration);

        // Draw animated brush tip
        ctx.strokeStyle = '#ea580c';
        ctx.lineWidth = 14;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);

        if (!p3) {
          const curX = p1.x + (p2.x - p1.x) * progress;
          const curY = p1.y + (p2.y - p1.y) * progress;
          ctx.lineTo(curX, curY);
        } else {
          if (progress < 0.5) {
            const segP = progress * 2;
            const curX = p1.x + (p2.x - p1.x) * segP;
            const curY = p1.y + (p2.y - p1.y) * segP;
            ctx.lineTo(curX, curY);
          } else {
            ctx.lineTo(p2.x, p2.y);
            const segP = (progress - 0.5) * 2;
            const curX = p2.x + (p3.x - p2.x) * segP;
            const curY = p2.y + (p3.y - p2.y) * segP;
            ctx.lineTo(curX, curY);
          }
        }
        ctx.stroke();

        if (progress < 1) {
          requestAnimationFrame(step);
        } else {
          strokeIdx++;
          setTimeout(animateSingleVector, 200);
        }
      }

      requestAnimationFrame(step);
    }

    animateSingleVector();
  }

  // --- Progress & Score Persistence Engine ---
  function saveLessonProgressRecord(lessonId, score, completed) {
    if (!lessonId || !isAuthenticatedMember()) return;
    try {
      const cleanId = String(lessonId).trim();
      const storageKey = getScopedProgressKey();
      let allProgress = {};
      try {
        allProgress = JSON.parse(localStorage.getItem(storageKey) || '{}');
      } catch (e) {}

      const prev = allProgress[cleanId] || {};
      const explicitFalse = completed === false;
      const isDone = explicitFalse ? false : Boolean(completed || prev.completed);
      allProgress[cleanId] = {
        percent: isDone ? 100 : (explicitFalse ? 0 : Math.max(prev.percent || 0, Math.min(100, score || 0))),
        completed: isDone,
        score: Math.max(prev.score || 0, score || 0),
        lastUpdated: Date.now()
      };

      if (window.LinguaAuth && typeof window.LinguaAuth.recordLessonCompletedProgress === 'function') {
        if (isDone) {
          window.LinguaAuth.recordLessonCompletedProgress(cleanId, true).catch(() => {});
        } else if (explicitFalse) {
          window.LinguaAuth.recordLessonCompletedProgress(cleanId, false).catch(() => {});
        }
      }
      localStorage.setItem(storageKey, JSON.stringify(allProgress));
      if (window.LinguaAuthUI && typeof window.LinguaAuthUI.syncMemberMenuTools === 'function') {
        window.LinguaAuthUI.syncMemberMenuTools();
      }
      if (activeLesson && isSameLessonId(activeLesson.id, cleanId)) {
        const heroFinishBtn = document.getElementById('btnHeroFinishReview');
        if (heroFinishBtn) {
          heroFinishBtn.classList.toggle('is-completed', isDone);
          heroFinishBtn.innerHTML = isDone ? '✓ Completed · Review' : '✓ Finish &amp; Review';
        }
      }
    } catch (e) {
      console.warn('Could not save lesson progress to localStorage:', e);
    }
  }
  window.saveLessonProgressRecord = saveLessonProgressRecord;

  function completeCurriculumLesson(lesson, options = {}) {
    if (!lesson) return;
    const score = typeof options.score === 'number' ? options.score : 100;
    const ordered = getOrderedWorkspaceTabsForLesson(lesson);
    if (lesson.id) {
      persistLessonTabProgressUpdate(lesson, {
        completedTabs: [...ordered],
        highestUnlockedTab: ordered[ordered.length - 1] || 'speaking',
        lastCompletedTab: ordered[ordered.length - 1] || 'speaking',
        progressPct: 100
      });
    }
    if (lesson.id && isAuthenticatedMember()) {
      saveLessonProgressRecord(lesson.id, score, true);
    }
    if (window.LinguaAuthUI && typeof window.LinguaAuthUI.syncMemberMenuTools === 'function') {
      window.LinguaAuthUI.syncMemberMenuTools();
    }
    renderLessonGrid();
    if (activeLesson && isSameLessonId(activeLesson.id, lesson.id)) {
      refreshWorkspaceTabGatingUI(lesson);
    }

    const lessonTitle = lesson.title
      ? `${lesson.title}${lesson.chineseTitle ? ` (${lesson.chineseTitle})` : ''}`
      : lesson.id || 'Mandarin Lesson';

    if (window.LinguaReview && typeof window.LinguaReview.openLessonReviewModal === 'function') {
      window.LinguaReview.openLessonReviewModal({
        lessonId: lesson.id || 'lesson',
        title: lessonTitle,
        audience: `${getLessonCourse(lesson) || activeCourseName || 'HSK 2'} Track`,
        source: 'lessons'
      });
    }
  }
  window.completeCurriculumLesson = completeCurriculumLesson;

  function saveUserScore(points) {
    try {
      const currentScore = parseInt(localStorage.getItem('linguapath_user_score') || '0', 10) || 0;
      const addPoints = parseInt(points, 10) || 10;
      const newScore = currentScore + addPoints;
      localStorage.setItem('linguapath_user_score', String(newScore));

      if (isAuthenticatedMember() && window.LinguaAuthUI && typeof window.LinguaAuthUI.syncMemberMenuTools === 'function') {
        window.LinguaAuthUI.syncMemberMenuTools();
      }
    } catch (e) {
      console.warn('Could not save user score:', e);
    }
  }
  window.saveUserScore = saveUserScore;

  // --- STRICT STROKE-ORDER WRITING ENGINE ---
  let userMistakesCount = 0;

  function getHanziPositioner(size, padding) {
    const effectiveSize = Math.max(120, Number(size) || canvasCssSize || 320);
    const pad = Number.isFinite(padding)
      ? padding
      : Math.max(10, Math.round(effectiveSize * 0.04));
    const scale = (effectiveSize - 2 * pad) / 1024;
    const xOffset = pad;
    const yOffset = 124 * scale + pad;
    return {
      size: effectiveSize,
      padding: pad,
      scale,
      xOffset,
      yOffset,
      toCanvas(hx, hy) {
        return {
          x: hx * scale + xOffset,
          y: (effectiveSize - yOffset) - hy * scale
        };
      },
      toHanzi(cx, cy) {
        return {
          x: (cx - xOffset) / scale,
          y: ((effectiveSize - yOffset) - cy) / scale
        };
      }
    };
  }

  function getLoadedHanziCharData(cleanChar) {
    if (!cleanChar) return null;
    if (hanziCharDataCache[cleanChar] && Array.isArray(hanziCharDataCache[cleanChar].medians)) {
      return hanziCharDataCache[cleanChar];
    }
    if (
      typeof window !== 'undefined' &&
      window.EMBEDDED_HANZI_DATA &&
      window.EMBEDDED_HANZI_DATA[cleanChar] &&
      Array.isArray(window.EMBEDDED_HANZI_DATA[cleanChar].medians)
    ) {
      hanziCharDataCache[cleanChar] = window.EMBEDDED_HANZI_DATA[cleanChar];
      return hanziCharDataCache[cleanChar];
    }
    return null;
  }

  function getAuthoritativeStrokeCount(currentChar, vectors) {
    const rawChar = typeof currentChar === 'string'
      ? currentChar
      : (currentChar && (currentChar.character || currentChar.char || currentChar.word || currentChar.title || '')) || '';
    const cleanChar = (String(rawChar).match(/[\u4e00-\u9fa5]/) || [''])[0];
    const loadedData = getLoadedHanziCharData(cleanChar);
    if (loadedData && Array.isArray(loadedData.medians) && loadedData.medians.length > 0) {
      return loadedData.medians.length;
    }
    if (currentChar && Number(currentChar.resolvedStrokeCount) > 0) {
      return Number(currentChar.resolvedStrokeCount);
    }
    if (Array.isArray(vectors) && vectors.length > 0) {
      return vectors.length;
    }
    return (currentChar && parseInt(currentChar.strokeCount, 10)) || 4;
  }

  function clearCanvasSurface() {
    if (!canvas || !ctx) return;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.restore();
  }

  function startStrokeWriting(currentChar, lesson, chars) {
    if (isStrokeAnimating) {
      stopStrokeAnimation();
    }
    if (writingHintFlashTimer) {
      clearTimeout(writingHintFlashTimer);
      writingHintFlashTimer = null;
    }

    activeWritingChar = currentChar;
    activeWritingLesson = lesson;
    activeWritingChars = chars;

    const vectors = getCharacterStrokeVectors(currentChar);
    const total = getAuthoritativeStrokeCount(currentChar, vectors);
    const stepBadge = document.getElementById('strokeStepBadge');
    const stepHint = document.getElementById('strokeOrderHintText');
    const stepBar = document.getElementById('strokeOrderStepBar');
    const liveScoresRow = document.getElementById('strokeLiveScoresRow');

    drawnStrokes = [];
    strokeScores = [];
    currentStrokePoints = [];
    userMistakesCount = 0;
    consecutiveMistakesOnStep = 0;

    clearCanvasSurface();

    if (stepBar) {
      stepBar.classList.remove('is-error', 'is-complete', 'stroke-error-shake');
    }

    const isMultiCharWord = Boolean(currentChar && Number(currentChar.totalGlyphs) >= 2);
    const slotPrefix = isMultiCharWord
      ? `Char ${Number(currentChar.activeGlyphIndex || 0) + 1}/${Number(currentChar.totalGlyphs)} · `
      : '';
    const firstVector = vectors[0] || { label: '1st Stroke', direction: 'Follow stroke order' };
    if (stepBadge) stepBadge.textContent = `${slotPrefix}Stroke 1 / ${total}`;
    if (stepHint) {
      stepHint.innerHTML = `Draw <strong>Stroke 1</strong>: <span class="chinese-kaiti" style="color: #ea580c; font-weight: bold;">${escapeHTML(firstVector.label || '1st Stroke')}</span> (${escapeHTML(firstVector.direction || 'Follow stroke order')})`;
    }
    if (liveScoresRow) {
      liveScoresRow.innerHTML = '<span style="font-size: 0.8rem; color: #78716c; font-style: italic;">Draw strokes step-by-step in exact sequence</span>';
    }

    if (currentHanziWriter && typeof currentHanziWriter.cancelQuiz === 'function') {
      try { currentHanziWriter.cancelQuiz(); } catch (e) {}
    }
  }

  function redrawCanvasFromStrokes() {
    if (!canvas || !ctx) return;
    clearCanvasSurface();

    ctx.lineWidth = brushSizes[currentBrushIndex] || 10;
    ctx.strokeStyle = currentColor || '#ea580c';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    drawnStrokes.forEach(strokePoints => {
      if (!strokePoints || strokePoints.length < 2) return;
      ctx.beginPath();
      ctx.moveTo(strokePoints[0].x, strokePoints[0].y);
      for (let i = 1; i < strokePoints.length; i++) {
        ctx.lineTo(strokePoints[i].x, strokePoints[i].y);
      }
      ctx.stroke();
    });
  }

  function flashTargetStrokeHint(strokeIdx, expectedVector) {
    if (currentHanziWriter && typeof currentHanziWriter.highlightStroke === 'function') {
      try {
        currentHanziWriter.highlightStroke(strokeIdx);
        return;
      } catch (e) {}
    }
    if (!canvas || !ctx || !expectedVector || !Array.isArray(expectedVector.pts) || expectedVector.pts.length < 2) {
      return;
    }
    if (writingHintFlashTimer) {
      clearTimeout(writingHintFlashTimer);
      writingHintFlashTimer = null;
    }
    redrawCanvasFromStrokes();
    ctx.save();
    ctx.strokeStyle = 'rgba(37, 99, 235, 0.72)';
    ctx.lineWidth = Math.max(6, (brushSizes[currentBrushIndex] || 10) - 2);
    ctx.setLineDash([8, 6]);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(expectedVector.pts[0].x, expectedVector.pts[0].y);
    for (let k = 1; k < expectedVector.pts.length; k++) {
      ctx.lineTo(expectedVector.pts[k].x, expectedVector.pts[k].y);
    }
    ctx.stroke();
    const startPt = expectedVector.pts[0];
    ctx.setLineDash([]);
    ctx.fillStyle = '#2563eb';
    ctx.beginPath();
    ctx.arc(startPt.x, startPt.y, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    writingHintFlashTimer = setTimeout(() => {
      writingHintFlashTimer = null;
      if (!isDrawing && !isStrokeAnimating) {
        redrawCanvasFromStrokes();
      }
    }, 850);
  }

  function classifyStrokeMetadata(hanziPts, idx, parsedStepLabel, presetMeta) {
    const pStart = hanziPts[0];
    const pEnd = hanziPts[hanziPts.length - 1];
    const dx = pEnd.x - pStart.x;
    const dyCanvas = -(pEnd.y - pStart.y); // positive dyCanvas means downward on screen
    const pathLen = polylineLength(hanziPts);
    const stepText = String(parsedStepLabel || (presetMeta && presetMeta.label) || '').toLowerCase();

    let type = presetMeta ? presetMeta.type : 'stroke';
    let label = parsedStepLabel || (presetMeta && presetMeta.label) || '';
    let direction = (presetMeta && presetMeta.direction) || '';

    if ((stepText.includes('horizontal') && !stepText.includes('turn')) || (stepText.includes('横') && !stepText.includes('折') && !stepText.includes('钩'))) {
      type = 'horizontal';
      if (!direction) direction = 'Left to right (从左到右)';
    } else if ((stepText.includes('vertical') && !stepText.includes('turn')) || (stepText.includes('竖') && !stepText.includes('折') && !stepText.includes('弯'))) {
      type = 'vertical';
      if (!direction) direction = 'Top to bottom (从上到下)';
    } else if (stepText.includes('dot') || stepText.includes('点')) {
      type = 'dot';
      if (!direction) direction = 'Top to bottom-right';
    } else if (stepText.includes('slant') || stepText.includes('left fall') || stepText.includes('撇')) {
      type = 'left_fall';
      if (!direction) direction = 'Top-right to bottom-left';
    } else if ((stepText.includes('right') && stepText.includes('fall')) || stepText.includes('捺')) {
      type = 'right_fall';
      if (!direction) direction = 'Top-left to bottom-right';
    } else if (stepText.includes('turn') || stepText.includes('hook') || stepText.includes('corner') || stepText.includes('折') || stepText.includes('钩')) {
      type = 'corner';
      if (!direction) direction = 'Follow stroke turn in order';
    }

    if (!label) {
      if (pathLen < 125) {
        type = 'dot';
        label = `第${idx + 1}笔 丶 点 (Dot)`;
        direction = direction || 'Top to bottom-right';
      } else if (hanziPts.length >= 3 && Math.abs(dyCanvas) > 80 && Math.abs(dx) > 80) {
        type = 'corner';
        label = `第${idx + 1}笔 折/钩 (Turn / Hook)`;
        direction = direction || 'Follow stroke turn smoothly';
      } else if (Math.abs(dx) > Math.abs(dyCanvas) * 1.45 && dx > 0) {
        type = 'horizontal';
        label = `第${idx + 1}笔 一 横 (Horizontal)`;
        direction = direction || 'Left to right (从左到右)';
      } else if (Math.abs(dyCanvas) > Math.abs(dx) * 1.45 && dyCanvas > 0) {
        type = 'vertical';
        label = `第${idx + 1}笔 丨 竖 (Vertical)`;
        direction = direction || 'Top to bottom (从上到下)';
      } else if (dx < 0 && dyCanvas > 0) {
        type = 'left_fall';
        label = `第${idx + 1}笔 丿 撇 (Left Falling)`;
        direction = direction || 'Top-right to bottom-left';
      } else if (dx > 0 && dyCanvas > 0) {
        type = 'right_fall';
        label = `第${idx + 1}笔 ㇏ 捺 (Right Falling)`;
        direction = direction || 'Top-left to bottom-right';
      } else if (dx > 0 && dyCanvas < 0) {
        type = 'rising';
        label = `第${idx + 1}笔 提 (Rising)`;
        direction = direction || 'Lower-left to upper-right';
      } else {
        type = 'corner';
        label = `第${idx + 1}笔 折/钩 (Fold / Hook)`;
        direction = direction || 'Follow stroke trajectory';
      }
    }

    return { type, label, direction: direction || 'Follow stroke direction' };
  }

  // Exact Character Stroke Animation & Geometry Engine
  function getCharacterStrokeVectors(currentChar, customPositioner) {
    if (!currentChar) return [];
    let char = '';
    let count = 4;
    let parsedSteps = [];

    if (typeof currentChar === 'string') {
      char = currentChar.trim();
    } else if (typeof currentChar === 'object' && currentChar !== null) {
      char = (currentChar.character || currentChar.char || currentChar.word || currentChar.title || '').trim();
      count = parseInt(currentChar.strokeCount, 10) || 4;
      const stepsStr = currentChar.strokeOrderSteps || currentChar.stroke_order_steps || '';
      if (stepsStr) {
        parsedSteps = stepsStr.split(/[,;\n]+/).map(s => s.trim()).filter(Boolean);
        if (parsedSteps.length <= 1) {
          parsedSteps = stepsStr.split(/(?=\d+\s*[\.\：\-])/).map(s => s.trim()).filter(Boolean);
        }
      }
    }

    const cleanChar = (String(char).match(/[\u4e00-\u9fa5]/) || ['早'])[0];
    const positioner = customPositioner || getHanziPositioner(canvasCssSize, canvasPaddingPx);
    const ref320Pos = getHanziPositioner(320, 12);

    const charMap = {
      "我": [
        { type: "left_fall", x1: 150, y1: 50, x2: 100, y2: 90, label: "1.ノ Top Left Fall", direction: "Top-right to bottom-left" },
        { type: "horizontal", x1: 70, y1: 110, x2: 240, y2: 110, label: "2.一 Main Horizontal", direction: "Left to right" },
        { type: "v_hook", x1: 120, y1: 90, x2: 120, y2: 260, x3: 95, y3: 240, label: "3.亅 Vertical Hook", direction: "Top to bottom" },
        { type: "rising", x1: 60, y1: 220, x2: 140, y2: 170, label: "4.提 Lower Rising Stroke", direction: "Lower-left to upper-right" },
        { type: "slant_hook", x1: 170, y1: 60, x2: 240, y2: 250, x3: 265, y3: 230, label: "5.㇂ Slant Hook", direction: "Top-left to bottom-right" },
        { type: "left_fall", x1: 210, y1: 140, x2: 160, y2: 210, label: "6.撇 Middle Left Fall", direction: "Top-right to bottom-left" },
        { type: "dot", x1: 220, y1: 70, x2: 250, y2: 100, label: "7.丶 Top Right Dot", direction: "Top to bottom-right" }
      ],
      "你": [
        { type: "left_fall", x1: 90, y1: 60, x2: 60, y2: 140, label: "1.ノ Person Slant", direction: "Top-right to bottom-left" },
        { type: "vertical", x1: 75, y1: 130, x2: 75, y2: 270, label: "2.丨 Person Vertical", direction: "Top to bottom" },
        { type: "left_fall", x1: 200, y1: 60, x2: 170, y2: 100, label: "3.ノ Top Slant", direction: "Top-right to bottom-left" },
        { type: "v_hook", x1: 150, y1: 100, x2: 250, y2: 100, x3: 230, y3: 140, label: "4.乛 Hook", direction: "Left to right, then down" },
        { type: "v_hook", x1: 195, y1: 110, x2: 195, y2: 260, x3: 170, y3: 240, label: "5.亅 Center Hook", direction: "Top to bottom" },
        { type: "dot", x1: 140, y1: 150, x2: 120, y2: 210, label: "6.丶 Left Dot", direction: "Top to bottom" },
        { type: "dot", x1: 230, y1: 150, x2: 260, y2: 210, label: "7.丶 Right Dot", direction: "Top to bottom-right" }
      ],
      "他": [
        { type: "left_fall", x1: 90, y1: 60, x2: 60, y2: 140, label: "1.ノ Person Slant", direction: "Top-right to bottom-left" },
        { type: "vertical", x1: 75, y1: 130, x2: 75, y2: 270, label: "2.丨 Person Vertical", direction: "Top to bottom" },
        { type: "horizontal", x1: 140, y1: 120, x2: 260, y2: 120, label: "3.乛 Top Horizontal Hook", direction: "Left to right" },
        { type: "vertical", x1: 170, y1: 80, x2: 170, y2: 240, label: "4.丨 Center Vertical", direction: "Top to bottom" },
        { type: "v_hook", x1: 220, y1: 80, x2: 220, y2: 260, x3: 250, y3: 220, label: "5.乚 Curved Hook", direction: "Top to bottom, curved right" }
      ],
      "早": [
        { type: "vertical", x1: 115, y1: 80, x2: 115, y2: 170, label: "1.丨 Left Vertical of 日", direction: "Top to bottom" },
        { type: "corner", x1: 115, y1: 80, x2: 205, y2: 80, x3: 205, y3: 170, label: "2.𠃍 Top-Right Corner of 日", direction: "Left to right, then down" },
        { type: "horizontal", x1: 115, y1: 125, x2: 205, y2: 125, label: "3.一 Middle Bar of 日", direction: "Left to right" },
        { type: "horizontal", x1: 115, y1: 170, x2: 205, y2: 170, label: "4.一 Bottom Bar of 日", direction: "Left to right" },
        { type: "horizontal", x1: 85, y1: 215, x2: 235, y2: 215, label: "5.一 Lower Cross Bar", direction: "Left to right" },
        { type: "vertical", x1: 160, y1: 125, x2: 160, y2: 275, label: "6.丨 Central Vertical Drop", direction: "Top to bottom" }
      ],
      "好": [
        { type: "slant_angle", x1: 100, y1: 70, x2: 70, y2: 140, x3: 130, y3: 180, label: "1.ㄑ Slant Angle", direction: "Top-right to bottom-left" },
        { type: "left_fall", x1: 130, y1: 90, x2: 60, y2: 250, label: "2.ノ Left Falling", direction: "Top-right to bottom-left" },
        { type: "horizontal", x1: 40, y1: 150, x2: 140, y2: 150, label: "3.一 Cross Bar", direction: "Left to right" },
        { type: "corner", x1: 180, y1: 80, x2: 250, y2: 80, x3: 220, y3: 120, label: "4.乛 Top Hook", direction: "Left to right, then hook down" },
        { type: "v_hook", x1: 215, y1: 120, x2: 215, y2: 260, x3: 190, y3: 240, label: "5.亅 Vertical Hook", direction: "Top to bottom" },
        { type: "horizontal", x1: 150, y1: 160, x2: 270, y2: 160, label: "6.一 Center Bar", direction: "Left to right" }
      ],
      "水": [
        { type: "v_hook", x1: 160, y1: 50, x2: 160, y2: 270, x3: 130, y3: 240, label: "1.亅 Center Hook", direction: "Top to bottom" },
        { type: "corner_slant", x1: 70, y1: 120, x2: 120, y2: 120, x3: 80, y3: 170, label: "2.㇇ Horizontal Slant", direction: "Left to right, then down-left" },
        { type: "left_fall", x1: 120, y1: 170, x2: 50, y2: 260, label: "3.ノ Left Fall", direction: "Top-right to bottom-left" },
        { type: "right_fall", x1: 180, y1: 130, x2: 270, y2: 260, label: "4.㇏ Right Fall", direction: "Top-left to bottom-right" }
      ],
      "大": [
        { type: "horizontal", x1: 60, y1: 120, x2: 260, y2: 120, label: "1.一 Main Horizontal", direction: "Left to right" },
        { type: "left_fall", x1: 160, y1: 70, x2: 60, y2: 270, label: "2.ノ Left Falling", direction: "Top-right to bottom-left" },
        { type: "right_fall", x1: 160, y1: 120, x2: 260, y2: 270, label: "3.㇏ Right Falling", direction: "Top-left to bottom-right" }
      ],
      "小": [
        { type: "v_hook", x1: 160, y1: 60, x2: 160, y2: 260, x3: 130, y3: 235, label: "1.亅 Center Hook", direction: "Top to bottom" },
        { type: "dot", x1: 90, y1: 120, x2: 60, y2: 180, label: "2.丶 Left Dot", direction: "Top to bottom-left" },
        { type: "dot", x1: 230, y1: 120, x2: 260, y2: 180, label: "3.丶 Right Dot", direction: "Top to bottom-right" }
      ],
      "人": [
        { type: "left_fall", x1: 160, y1: 60, x2: 60, y2: 270, label: "1.ノ Left Falling", direction: "Top-right to bottom-left" },
        { type: "right_fall", x1: 130, y1: 120, x2: 260, y2: 270, label: "2.㇏ Right Falling", direction: "Top-left to bottom-right" }
      ],
      "一": [
        { type: "horizontal", x1: 50, y1: 160, x2: 270, y2: 160, label: "1.一 Horizontal Bar", direction: "Left to right" }
      ],
      "二": [
        { type: "horizontal", x1: 80, y1: 110, x2: 240, y2: 110, label: "1.一 Top Bar", direction: "Left to right" },
        { type: "horizontal", x1: 50, y1: 210, x2: 270, y2: 210, label: "2.一 Bottom Bar", direction: "Left to right" }
      ],
      "三": [
        { type: "horizontal", x1: 80, y1: 90, x2: 240, y2: 90, label: "1.一 Top Bar", direction: "Left to right" },
        { type: "horizontal", x1: 100, y1: 160, x2: 220, y2: 160, label: "2.一 Middle Bar", direction: "Left to right" },
        { type: "horizontal", x1: 50, y1: 230, x2: 270, y2: 230, label: "3.一 Bottom Bar", direction: "Left to right" }
      ],
      "坐": [
        { type: "left_fall", x1: 100, y1: 60, x2: 70, y2: 120, label: "1.ノ Left Person", direction: "Top-right to bottom-left" },
        { type: "dot", x1: 110, y1: 85, x2: 130, y2: 120, label: "2.丶 Person Dot", direction: "Top to bottom-right" },
        { type: "left_fall", x1: 220, y1: 60, x2: 190, y2: 120, label: "3.ノ Right Person", direction: "Top-right to bottom-left" },
        { type: "dot", x1: 230, y1: 85, x2: 250, y2: 120, label: "4.丶 Person Dot", direction: "Top to bottom-right" },
        { type: "horizontal", x1: 80, y1: 150, x2: 240, y2: 150, label: "5.一 Middle Bar", direction: "Left to right" },
        { type: "vertical", x1: 160, y1: 40, x2: 160, y2: 270, label: "6.丨 Center Vertical", direction: "Top to bottom" },
        { type: "horizontal", x1: 40, y1: 270, x2: 280, y2: 270, label: "7.一 Ground Bar", direction: "Left to right" }
      ],
      "做": [
        { type: "left_fall", x1: 70, y1: 60, x2: 40, y2: 130, label: "1.ノ Person Slant", direction: "Top-right to bottom-left" },
        { type: "vertical", x1: 55, y1: 130, x2: 55, y2: 270, label: "2.丨 Person Drop", direction: "Top to bottom" },
        { type: "left_fall", x1: 130, y1: 60, x2: 100, y2: 100, label: "3.ノ Middle Slant", direction: "Top-right to bottom-left" },
        { type: "horizontal", x1: 90, y1: 100, x2: 160, y2: 100, label: "4.一 Top Bar", direction: "Left to right" },
        { type: "vertical", x1: 125, y1: 100, x2: 125, y2: 190, label: "5.丨 Center Bar", direction: "Top to bottom" },
        { type: "corner", x1: 95, y1: 140, x2: 155, y2: 140, x3: 155, y3: 190, label: "6.𠃍 Corner", direction: "Left to right, then down" },
        { type: "horizontal", x1: 95, y1: 190, x2: 155, y2: 190, label: "7.一 Box Bottom", direction: "Left to right" },
        { type: "left_fall", x1: 125, y1: 200, x2: 90, y2: 260, label: "8.ノ Lower Left", direction: "Top-right to bottom-left" },
        { type: "right_fall", x1: 125, y1: 210, x2: 165, y2: 260, label: "9.㇏ Lower Right", direction: "Top-left to bottom-right" },
        { type: "left_fall", x1: 220, y1: 60, x2: 190, y2: 130, label: "10.ノ Right Top Slant", direction: "Top-right to bottom-left" },
        { type: "right_fall", x1: 190, y1: 130, x2: 270, y2: 260, label: "11.㇏ Right Falling", direction: "Top-left to bottom-right" }
      ],
      "爱": [
        { type: "left_fall", x1: 160, y1: 40, x2: 120, y2: 80, label: "1.ノ Top Slant", direction: "Top-right to bottom-left" },
        { type: "dot", x1: 80, y1: 80, x2: 100, y2: 110, label: "2.丶 Left Dot", direction: "Top to bottom-right" },
        { type: "dot", x1: 140, y1: 80, x2: 160, y2: 110, label: "3.丶 Middle Dot", direction: "Top to bottom-right" },
        { type: "left_fall", x1: 220, y1: 80, x2: 190, y2: 110, label: "4.ノ Right Slant", direction: "Top-right to bottom-left" },
        { type: "corner", x1: 60, y1: 130, x2: 260, y2: 130, x3: 240, y3: 160, label: "5.冖 Crown", direction: "Left to right, then hook down" },
        { type: "left_fall", x1: 130, y1: 160, x2: 90, y2: 210, label: "6.ノ Heart Slant", direction: "Top-right to bottom-left" },
        { type: "corner", x1: 90, y1: 190, x2: 230, y2: 190, x3: 210, y3: 230, label: "7.乛 Heart Hook", direction: "Left to right, then hook" },
        { type: "left_fall", x1: 150, y1: 200, x2: 80, y2: 280, label: "8.ノ Lower Left", direction: "Top-right to bottom-left" },
        { type: "right_fall", x1: 150, y1: 210, x2: 270, y2: 280, label: "9.㇏ Lower Right", direction: "Top-left to bottom-right" }
      ],
      "请": [
        { type: "dot", x1: 95, y1: 70, x2: 110, y2: 95, label: "1. Dot (丶)", direction: "Top to bottom-right" },
        { type: "corner", x1: 65, y1: 130, x2: 120, y2: 115, x3: 95, y3: 155, label: "2. Horizontal-turn-lift (㇊)", direction: "Left to right, then down-left" },
        { type: "horizontal", x1: 150, y1: 75, x2: 245, y2: 75, label: "3. Horizontal (一)", direction: "Left to right" },
        { type: "horizontal", x1: 165, y1: 120, x2: 230, y2: 120, label: "4. Horizontal (一)", direction: "Left to right" },
        { type: "vertical", x1: 195, y1: 50, x2: 195, y2: 160, label: "5. Vertical (丨)", direction: "Top to bottom" },
        { type: "horizontal", x1: 140, y1: 160, x2: 260, y2: 160, label: "6. Horizontal (一)", direction: "Left to right" },
        { type: "vertical", x1: 160, y1: 180, x2: 160, y2: 275, label: "7. Vertical (丨)", direction: "Top to bottom" },
        { type: "corner", x1: 160, y1: 180, x2: 235, y2: 180, x3: 235, y3: 275, label: "8. Horizontal-turn-hook (𠃌)", direction: "Left to right, then down-hook" },
        { type: "horizontal", x1: 175, y1: 210, x2: 220, y2: 210, label: "9. Horizontal (一)", direction: "Left to right" },
        { type: "horizontal", x1: 175, y1: 240, x2: 220, y2: 240, label: "10. Horizontal (一)", direction: "Left to right" }
      ],
      "鸭": [
        { type: "vertical", x1: 110, y1: 50, x2: 110, y2: 150, label: "1. Vertical (丨)", direction: "Top to bottom" },
        { type: "corner", x1: 110, y1: 50, x2: 190, y2: 50, x3: 190, y3: 130, label: "2. Horizontal-turn (𠃍)", direction: "Left to right, then down" },
        { type: "horizontal", x1: 125, y1: 90, x2: 175, y2: 90, label: "3. Horizontal (一)", direction: "Left to right" },
        { type: "horizontal", x1: 125, y1: 125, x2: 175, y2: 125, label: "4. Horizontal (一)", direction: "Left to right" },
        { type: "vertical", x1: 150, y1: 50, x2: 150, y2: 165, label: "5. Vertical (丨)", direction: "Top to bottom" },
        { type: "left_fall", x1: 210, y1: 50, x2: 180, y2: 100, label: "6. Slant (丿)", direction: "Top-right to bottom-left" },
        { type: "corner", x1: 180, y1: 100, x2: 245, y2: 100, x3: 245, y3: 260, label: "7. Horizontal-turn-hook (㇆)", direction: "Left to right, then down-hook" },
        { type: "dot", x1: 195, y1: 130, x2: 210, y2: 150, label: "8. Dot (丶)", direction: "Top to bottom-right" },
        { type: "corner", x1: 195, y1: 165, x2: 215, y2: 165, x3: 215, y3: 220, label: "9. Vertical-turn-hook (㇉)", direction: "Down, then hook" },
        { type: "horizontal", x1: 135, y1: 275, x2: 255, y2: 275, label: "10. Horizontal (一)", direction: "Left to right" }
      ],
      "吃": [
        { type: "vertical", x1: 90, y1: 75, x2: 90, y2: 185, label: "1. Vertical (丨)", direction: "Top to bottom" },
        { type: "corner", x1: 90, y1: 75, x2: 165, y2: 75, x3: 165, y3: 185, label: "2. Horizontal-turn (𠃍)", direction: "Left to right, then down" },
        { type: "horizontal", x1: 90, y1: 185, x2: 165, y2: 185, label: "3. Horizontal (一)", direction: "Left to right" },
        { type: "left_fall", x1: 235, y1: 65, x2: 185, y2: 120, label: "4. Top slant (丿)", direction: "Top-right to bottom-left" },
        { type: "horizontal", x1: 180, y1: 135, x2: 265, y2: 135, label: "5. Horizontal (一)", direction: "Left to right" },
        { type: "corner", x1: 190, y1: 135, x2: 220, y2: 265, x3: 260, y3: 245, label: "6. Curved hook (乙)", direction: "Down, then hook up-right" }
      ]
    };

    // 1. Authoritative MakeMeAHanzi medians (from embedded hanzi-data.js or runtime HanziWriter cache)
    const charData = getLoadedHanziCharData(cleanChar);
    if (charData && Array.isArray(charData.medians) && charData.medians.length > 0) {
      return charData.medians.map((medianPts, idx) => {
        const hanziPts = medianPts.map(pt => ({ x: pt[0], y: pt[1] }));
        const pts = hanziPts.map(pt => positioner.toCanvas(pt.x, pt.y));
        const pStart = pts[0];
        const pEnd = pts[pts.length - 1];
        const pMid = pts.length >= 3 ? pts[Math.floor(pts.length / 2)] : null;
        const pre = charMap[cleanChar] && charMap[cleanChar][idx];
        const meta = classifyStrokeMetadata(hanziPts, idx, parsedSteps[idx], pre);

        const out = {
          type: meta.type,
          x1: Math.round(pStart.x),
          y1: Math.round(pStart.y),
          x2: Math.round(pMid ? pMid.x : pEnd.x),
          y2: Math.round(pMid ? pMid.y : pEnd.y),
          pts,
          hanziPts,
          len: Math.round(polylineLength(hanziPts)),
          label: meta.label,
          direction: meta.direction
        };
        if (pMid) {
          out.x3 = Math.round(pEnd.x);
          out.y3 = Math.round(pEnd.y);
        }
        return out;
      });
    }

    // 2. Curated charMap fallback (converted to normalized 1024 space & projected to active canvas size)
    if (charMap[cleanChar]) {
      return charMap[cleanChar].map((st, idx) => {
        const rawCanvasPts = [{ x: st.x1, y: st.y1 }, { x: st.x2, y: st.y2 }];
        if (st.x3 !== undefined && st.y3 !== undefined) {
          rawCanvasPts.push({ x: st.x3, y: st.y3 });
        }
        const hanziPts = rawCanvasPts.map(p => ref320Pos.toHanzi(p.x, p.y));
        const pts = hanziPts.map(p => positioner.toCanvas(p.x, p.y));
        const pStart = pts[0];
        const pMidOrEnd = pts[1];
        const out = {
          ...st,
          x1: Math.round(pStart.x),
          y1: Math.round(pStart.y),
          x2: Math.round(pMidOrEnd.x),
          y2: Math.round(pMidOrEnd.y),
          pts,
          hanziPts,
          len: Math.round(polylineLength(hanziPts)),
          label: parsedSteps[idx] || st.label
        };
        if (pts[2]) {
          out.x3 = Math.round(pts[2].x);
          out.y3 = Math.round(pts[2].y);
        }
        return out;
      });
    }

    // 3. Generic count-based fallback when neither Hanzi data nor charMap has loaded
    const strokes = [];
    for (let i = 0; i < count; i++) {
      const t = i / Math.max(1, count - 1);
      const cy = 65 + t * 170;
      const stepLabel = parsedSteps[i];
      let rawCanvasPts;
      let type;
      let label;
      let direction;
      if (i % 2 === 0) {
        rawCanvasPts = [{ x: 60, y: cy }, { x: 260, y: cy }];
        type = "horizontal";
        label = stepLabel || `第${i + 1}笔 一 横 (Left to Right)`;
        direction = "Left to right (从左到右)";
      } else {
        const cx = 60 + ((i * 45) % 180);
        rawCanvasPts = [{ x: cx, y: Math.max(40, cy - 50) }, { x: cx, y: Math.min(280, cy + 60) }];
        type = "vertical";
        label = stepLabel || `第${i + 1}笔 丨 竖 (Top to Bottom)`;
        direction = "Top to bottom (从上到下)";
      }
      const hanziPts = rawCanvasPts.map(p => ref320Pos.toHanzi(p.x, p.y));
      const pts = hanziPts.map(p => positioner.toCanvas(p.x, p.y));
      strokes.push({
        type,
        x1: Math.round(pts[0].x),
        y1: Math.round(pts[0].y),
        x2: Math.round(pts[1].x),
        y2: Math.round(pts[1].y),
        pts,
        hanziPts,
        len: Math.round(polylineLength(hanziPts)),
        label,
        direction
      });
    }
    return strokes;
  }

  function polylineLength(pts) {
    if (!Array.isArray(pts) || pts.length < 2) return 0;
    let total = 0;
    for (let i = 1; i < pts.length; i++) {
      total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    }
    return total;
  }

  function resamplePolyline(pts, count = 20) {
    if (!Array.isArray(pts) || pts.length === 0) return [];
    if (pts.length === 1 || count <= 1) return [{ x: pts[0].x, y: pts[0].y }];
    const totalLen = polylineLength(pts);
    if (totalLen < 1e-3) {
      return Array.from({ length: count }, () => ({ x: pts[0].x, y: pts[0].y }));
    }
    const step = totalLen / (count - 1);
    const out = [{ x: pts[0].x, y: pts[0].y }];
    let prev = { x: pts[0].x, y: pts[0].y };
    let accum = 0;
    let i = 1;
    while (i < pts.length) {
      const cur = pts[i];
      const segLen = Math.hypot(cur.x - prev.x, cur.y - prev.y);
      if (accum + segLen >= step) {
        const t = (step - accum) / segLen;
        const nx = prev.x + t * (cur.x - prev.x);
        const ny = prev.y + t * (cur.y - prev.y);
        const np = { x: nx, y: ny };
        out.push(np);
        prev = np;
        accum = 0;
        if (out.length === count) break;
      } else {
        accum += segLen;
        prev = { x: cur.x, y: cur.y };
        i++;
      }
    }
    while (out.length < count) {
      const last = pts[pts.length - 1];
      out.push({ x: last.x, y: last.y });
    }
    return out;
  }

  function pointToSegmentDist(p, a, b) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lenSq = dx * dx + dy * dy;
    if (lenSq <= 1e-6) return Math.hypot(p.x - a.x, p.y - a.y);
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
    const px = a.x + t * dx;
    const py = a.y + t * dy;
    return Math.hypot(p.x - px, p.y - py);
  }

  function pointToPolylineMinDist(p, poly) {
    if (!poly || poly.length === 0) return 9999;
    if (poly.length === 1) return Math.hypot(p.x - poly[0].x, p.y - poly[0].y);
    let minD = Infinity;
    for (let i = 1; i < poly.length; i++) {
      const d = pointToSegmentDist(p, poly[i - 1], poly[i]);
      if (d < minD) minD = d;
    }
    return minD;
  }

  function simplifyJitterPoints(pts, minStep = 16) {
    if (!Array.isArray(pts) || pts.length <= 2) return pts || [];
    const out = [pts[0]];
    let last = pts[0];
    for (let i = 1; i < pts.length - 1; i++) {
      if (Math.hypot(pts[i].x - last.x, pts[i].y - last.y) >= minStep) {
        out.push(pts[i]);
        last = pts[i];
      }
    }
    const endPt = pts[pts.length - 1];
    if (Math.hypot(endPt.x - last.x, endPt.y - last.y) >= 1 || out.length === 1) {
      out.push(endPt);
    } else {
      out[out.length - 1] = endPt;
    }
    return out;
  }

  function scoreStrokeAgainstVector(rawUserHanziPts, expectedVector) {
    const expPoly = (expectedVector && Array.isArray(expectedVector.hanziPts) && expectedVector.hanziPts.length >= 2)
      ? expectedVector.hanziPts
      : [{ x: 200, y: 400 }, { x: 800, y: 400 }];

    const expLen = Math.max(1, polylineLength(expPoly));
    const isDot = expectedVector.type === 'dot' || expLen < 125;
    const userHanziPts = simplifyJitterPoints(rawUserHanziPts, isDot ? 8 : 26);
    const userLen = polylineLength(userHanziPts);

    if (userLen < (isDot ? 14 : 42)) {
      return {
        isMatch: false,
        score: 0,
        reason: 'too_short',
        avgDist: 9999,
        startDist: 9999,
        endDist: 9999,
        angleDiff: Math.PI
      };
    }

    const uStart = userHanziPts[0];
    const uEnd = userHanziPts[userHanziPts.length - 1];
    const eStart = expPoly[0];
    const eEnd = expPoly[expPoly.length - 1];

    const startDist = Math.hypot(uStart.x - eStart.x, uStart.y - eStart.y);
    const endDist = Math.hypot(uEnd.x - eEnd.x, uEnd.y - eEnd.y);

    const uResampled = resamplePolyline(userHanziPts, 20);
    const eResampled = resamplePolyline(expPoly, 20);

    let sumUtoE = 0;
    for (let i = 0; i < uResampled.length; i++) {
      sumUtoE += pointToPolylineMinDist(uResampled[i], expPoly);
    }
    const avgUserToExp = sumUtoE / uResampled.length;

    let sumEtoU = 0;
    for (let i = 0; i < eResampled.length; i++) {
      sumEtoU += pointToPolylineMinDist(eResampled[i], userHanziPts);
    }
    const avgExpToUser = sumEtoU / eResampled.length;

    const avgDist = Math.max(avgUserToExp, avgExpToUser * 0.9);

    // Directional agreement along resampled vectors
    let cosSum = 0;
    let cosCount = 0;
    for (let i = 1; i < uResampled.length; i++) {
      const ux = uResampled[i].x - uResampled[i - 1].x;
      const uy = uResampled[i].y - uResampled[i - 1].y;
      const ex = eResampled[i].x - eResampled[i - 1].x;
      const ey = eResampled[i].y - eResampled[i - 1].y;
      const uSeg = Math.hypot(ux, uy);
      const eSeg = Math.hypot(ex, ey);
      if (uSeg > 1e-3 && eSeg > 1e-3) {
        cosSum += (ux * ex + uy * ey) / (uSeg * eSeg);
        cosCount++;
      }
    }
    const avgSegCos = cosCount > 0 ? cosSum / cosCount : 1;

    const userAngle = Math.atan2(uEnd.y - uStart.y, uEnd.x - uStart.x);
    const expAngle = Math.atan2(eEnd.y - eStart.y, eEnd.x - eStart.x);
    let angleDiff = Math.abs(userAngle - expAngle);
    if (angleDiff > Math.PI) angleDiff = 2 * Math.PI - angleDiff;

    const lenRatio = userLen / expLen;

    const maxAvgDist = isDot ? 155 : 145;
    const maxEndpointDist = isDot ? 210 : 225;
    const minLenRatio = isDot ? 0.25 : 0.42;
    const maxLenRatio = isDot ? 3.5 : 2.6;

    let failReason = null;
    if (!isDot && (lenRatio < minLenRatio)) {
      failReason = 'too_short';
    } else if (!isDot && (avgSegCos < 0.25 || (expPoly.length === 2 && angleDiff > 1.05) || angleDiff > 1.35)) {
      failReason = 'wrong_direction';
    } else if (lenRatio > maxLenRatio) {
      failReason = 'wrong_shape';
    } else if (startDist > maxEndpointDist || endDist > maxEndpointDist) {
      failReason = 'wrong_position';
    } else if (avgDist > maxAvgDist) {
      failReason = 'wrong_position';
    }

    const distScore = Math.max(0, 1 - avgDist / 185);
    const anchorScore = Math.max(0, 1 - (startDist + endDist) / 520);
    const dirScore = isDot ? 1 : Math.max(0, (avgSegCos + 1) / 2);
    const rawScore = Math.round((distScore * 0.45 + anchorScore * 0.3 + dirScore * 0.25) * 100);

    return {
      isMatch: !failReason,
      score: Math.min(100, Math.max(15, rawScore)),
      reason: failReason || 'ok',
      avgDist,
      startDist,
      endDist,
      angleDiff,
      avgSegCos
    };
  }

  // Strict Stroke-by-Stroke Sequence & Polyline Evaluator (1024 MakeMeAHanzi space)
  function evaluateSingleStroke(points, strokeIdx, currentChar, customPositioner) {
    if (!points || points.length < 2) {
      return {
        pass: false,
        score: 0,
        reason: 'too_short',
        hint: '⚠️ Stroke too short. Please draw the full stroke on the canvas.',
        valueOf() { return 0; }
      };
    }

    const positioner = customPositioner || getHanziPositioner(canvasCssSize, canvasPaddingPx);
    const strokeVectors = getCharacterStrokeVectors(currentChar, positioner);
    const totalExpected = getAuthoritativeStrokeCount(currentChar, strokeVectors);

    if (strokeIdx >= totalExpected || strokeIdx >= strokeVectors.length) {
      return {
        pass: true,
        score: 75,
        reason: 'extra',
        hint: 'Character already complete.',
        valueOf() { return 75; }
      };
    }

    const userHanziPts = points.map(p => positioner.toHanzi(p.x, p.y));
    const expected = strokeVectors[strokeIdx];
    const expectedLabel = expected.label || `Stroke ${strokeIdx + 1}`;
    const expectedDir = expected.direction || 'Follow stroke order';

    const primaryEval = scoreStrokeAgainstVector(userHanziPts, expected);

    // Check if the user actually drew a LATER stroke out of sequence (better fit than expected stroke)
    let bestLaterMatch = null;
    for (let j = strokeIdx + 1; j < strokeVectors.length; j++) {
      const fwd = scoreStrokeAgainstVector(userHanziPts, strokeVectors[j]);
      const rev = scoreStrokeAgainstVector([...userHanziPts].reverse(), strokeVectors[j]);
      const candidate = fwd.score >= rev.score ? fwd : rev;
      if (candidate.isMatch || (candidate.avgDist < 165 && candidate.score >= 62)) {
        if (!bestLaterMatch || candidate.score > bestLaterMatch.eval.score) {
          bestLaterMatch = { index: j, eval: candidate };
        }
      }
    }

    // Check if user repeated an ALREADY drawn earlier stroke
    let bestPriorMatch = null;
    for (let k = 0; k < strokeIdx && k < strokeVectors.length; k++) {
      const prior = scoreStrokeAgainstVector(userHanziPts, strokeVectors[k]);
      if (prior.isMatch || (prior.avgDist < 145 && prior.score >= 65)) {
        if (!bestPriorMatch || prior.score > bestPriorMatch.eval.score) {
          bestPriorMatch = { index: k, eval: prior };
        }
      }
    }

    // Reject if a later stroke is genuinely a much better fit than the expected stroke
    const clearlyMeantLaterStroke = Boolean(
      bestLaterMatch &&
      bestLaterMatch.eval.avgDist < primaryEval.avgDist * 0.85 &&
      (
        !primaryEval.isMatch ||
        (bestLaterMatch.eval.score >= primaryEval.score + 12 && bestLaterMatch.eval.avgDist < primaryEval.avgDist * 0.72)
      )
    );

    if (clearlyMeantLaterStroke) {
      return {
        pass: false,
        score: 25,
        reason: 'wrong_sequence',
        matchedStroke: bestLaterMatch.index + 1,
        hint: `⚠️ Wrong sequence! That looks like Stroke ${bestLaterMatch.index + 1}. Draw <strong>${escapeHTML(expectedLabel)}</strong> (Stroke ${strokeIdx + 1}) first.`,
        valueOf() { return 25; }
      };
    }

    if (!primaryEval.isMatch) {
      // Check reversed direction on expected stroke
      const reversedEval = scoreStrokeAgainstVector([...userHanziPts].reverse(), expected);
      if (reversedEval.isMatch) {
        return {
          pass: false,
          score: 35,
          reason: 'wrong_direction',
          hint: `⚠️ Wrong stroke direction for <strong>${escapeHTML(expectedLabel)}</strong>! Draw ${escapeHTML(expectedDir)}.`,
          valueOf() { return 35; }
        };
      }

      if (bestPriorMatch && (!primaryEval.isMatch || bestPriorMatch.eval.avgDist < primaryEval.avgDist * 0.75)) {
        return {
          pass: false,
          score: 30,
          reason: 'already_drawn',
          matchedStroke: bestPriorMatch.index + 1,
          hint: `⚠️ Stroke ${bestPriorMatch.index + 1} is already done! Draw <strong>${escapeHTML(expectedLabel)}</strong> (Stroke ${strokeIdx + 1}) next.`,
          valueOf() { return 30; }
        };
      }

      if (primaryEval.reason === 'too_short') {
        return {
          pass: false,
          score: 20,
          reason: 'too_short',
          hint: `⚠️ Stroke too short! Draw the complete <strong>${escapeHTML(expectedLabel)}</strong> (${escapeHTML(expectedDir)}).`,
          valueOf() { return 20; }
        };
      }

      if (primaryEval.reason === 'wrong_direction') {
        return {
          pass: false,
          score: 35,
          reason: 'wrong_direction',
          hint: `⚠️ Wrong direction for <strong>${escapeHTML(expectedLabel)}</strong>! Follow: ${escapeHTML(expectedDir)}.`,
          valueOf() { return 35; }
        };
      }

      return {
        pass: false,
        score: primaryEval.score,
        reason: primaryEval.reason || 'wrong_position',
        hint: `⚠️ Incorrect placement for <strong>${escapeHTML(expectedLabel)}</strong>! Follow the highlighted blue guide on the grid.`,
        valueOf() { return primaryEval.score; }
      };
    }

    return {
      pass: true,
      score: Math.min(100, Math.max(60, primaryEval.score)),
      reason: 'ok',
      hint: `✅ Correct stroke!`,
      valueOf() { return this.score; }
    };
  }

  // --- HTML5 Canvas Writing & Pointer Events Engine ---
  let currentColor = '#ea580c';
  let brushSizes = [6, 10, 16];
  let currentBrushIndex = 1;

  function initWritingCanvas(currentChar, lesson, chars) {
    canvas = document.getElementById('strokeDrawCanvas');
    if (!canvas) return;

    activeWritingChar = currentChar;
    activeWritingLesson = lesson;
    activeWritingChars = chars;
    const loadToken = ++activeCanvasLoadToken;

    const rect = canvas.parentElement.getBoundingClientRect();
    const size = Math.max(200, Math.min(Math.round(rect.width || 320), 320));
    canvasCssSize = size;
    canvasPaddingPx = Math.max(10, Math.round(size * 0.04));

    canvas.width = size * window.devicePixelRatio;
    canvas.height = size * window.devicePixelRatio;
    canvas.style.width = `${size}px`;
    canvas.style.height = `${size}px`;

    ctx = canvas.getContext('2d');
    ctx.setTransform(window.devicePixelRatio, 0, 0, window.devicePixelRatio, 0, 0);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = brushSizes[currentBrushIndex];
    ctx.strokeStyle = currentColor;

    canvas.style.touchAction = 'none';
    canvas.style.pointerEvents = 'auto';
    canvas.style.zIndex = '10';
    canvas.style.cursor = 'crosshair';

    // Direct pointer event binding on the canvas for reliable stroke start & stop
    canvas.onpointerdown = handlePointerDown;
    canvas.onpointermove = handlePointerMove;
    canvas.onpointerup = handlePointerUp;
    canvas.onpointercancel = handlePointerCancel;
    canvas.onpointerleave = handlePointerLeave;

    // Helper to ensure container is mounted and visible with valid dimensions
    function waitForContainerMountedAndVisible(container, callback, maxFrames = 25) {
      if (!container) return;
      let frameCount = 0;
      function poll() {
        frameCount++;
        const isMounted = document.body.contains(container);
        const cRect = container.getBoundingClientRect();
        const style = window.getComputedStyle(container);
        const isVisible = style.display !== 'none' && style.visibility !== 'hidden' && cRect.width > 0;
        if (isMounted && isVisible) {
          callback();
        } else if (frameCount < maxFrames) {
          requestAnimationFrame(poll);
        } else {
          callback();
        }
      }
      requestAnimationFrame(poll);
    }

    // Initialize single, high-precision HanziWriter instance aligned with canvas size & padding
    const targetElement = document.getElementById('hanziWriterTarget');
    if (targetElement) {
      targetElement.style.pointerEvents = 'none';
      targetElement.style.zIndex = '3';
      targetElement.classList.remove('hidden');
      targetElement.innerHTML = '';
      const rawCharStr = (currentChar && (currentChar.character || currentChar.char || (typeof currentChar === 'string' ? currentChar : ''))) || '早';
      const validChar = (String(rawCharStr).match(/[\u4e00-\u9fa5]/) || ['早'])[0];

      if (window.HanziWriter && validChar) {
        waitForContainerMountedAndVisible(targetElement, () => {
          if (loadToken !== activeCanvasLoadToken) return;
          try {
            if (currentHanziWriter && typeof currentHanziWriter.cancelQuiz === 'function') {
              try { currentHanziWriter.cancelQuiz(); } catch (e) {}
            }
            const tRect = targetElement.getBoundingClientRect();
            const measuredSize = Math.round(Math.min(tRect.width || 0, tRect.height || 0));
            const computedSize = measuredSize > 40 ? measuredSize : size;
            canvasCssSize = computedSize;
            canvasPaddingPx = Math.max(10, Math.round(computedSize * 0.04));

            if (Math.round(parseFloat(canvas.style.width) || 0) !== computedSize) {
              canvas.width = computedSize * window.devicePixelRatio;
              canvas.height = computedSize * window.devicePixelRatio;
              canvas.style.width = `${computedSize}px`;
              canvas.style.height = `${computedSize}px`;
              ctx.setTransform(window.devicePixelRatio, 0, 0, window.devicePixelRatio, 0, 0);
              ctx.lineCap = 'round';
              ctx.lineJoin = 'round';
              ctx.lineWidth = brushSizes[currentBrushIndex];
              ctx.strokeStyle = currentColor;
            }

            currentHanziWriter = HanziWriter.create(targetElement, validChar, {
              width: computedSize,
              height: computedSize,
              padding: canvasPaddingPx,
              showOutline: showGhostChar,
              showCharacter: false,
              strokeColor: '#ea580c',
              outlineColor: 'rgba(234, 88, 12, 0.28)',
              highlightColor: '#2563eb',
              strokeHighlightSpeed: 1.8,
              drawingWidth: 16,
              strokeAnimationSpeed: 1.2,
              delayBetweenStrokes: 250,
              charDataLoader: function (charToLoad, onComplete, onError) {
                const cached = getLoadedHanziCharData(charToLoad);
                if (cached) {
                  onComplete(cached);
                  return;
                }
                fetch(`https://cdn.jsdelivr.net/npm/hanzi-writer-data@2.0.1/${encodeURIComponent(charToLoad)}.json`)
                  .then(res => {
                    const ct = res && res.headers ? String(res.headers.get('content-type') || '') : '';
                    if (!res.ok || /text\/html/i.test(ct)) throw new Error(`HTTP ${res.status}`);
                    return res.json();
                  })
                  .then(data => {
                    if (data && Array.isArray(data.medians)) {
                      hanziCharDataCache[charToLoad] = data;
                    }
                    onComplete(data);
                  })
                  .catch(err => {
                    if (typeof onError === 'function') onError(err);
                  });
              },
              onLoadCharDataError: function (err) {
                console.warn('HanziWriter data notice for ' + validChar, err);
              },
              onLoadCharDataSuccess: function (loadedData) {
                if (loadToken !== activeCanvasLoadToken) return;
                if (loadedData && Array.isArray(loadedData.medians) && loadedData.medians.length > 0) {
                  hanziCharDataCache[validChar] = loadedData;
                  glyphStrokeCounts[validChar] = loadedData.medians.length;
                  if (activeWritingChar) {
                    activeWritingChar.resolvedStrokeCount = loadedData.medians.length;
                  }
                  const strokeCountEl = document.getElementById('charStrokeCountDisplay');
                  if (strokeCountEl) {
                    const isMultiWord = Boolean(activeWritingChar && Number(activeWritingChar.totalGlyphs) >= 2);
                    strokeCountEl.textContent = `✏️ ${loadedData.medians.length} Strokes${isMultiWord ? ` (${validChar})` : ''}`;
                  }
                }
                if (drawnStrokes.length === 0) {
                  startStrokeWriting(currentChar, lesson, chars);
                } else {
                  updateStrokeBadgesUI(activeWritingChar);
                }
              }
            });
            if (drawnStrokes.length === 0) {
              startStrokeWriting(currentChar, lesson, chars);
            }
          } catch (err) {
            console.warn('HanziWriter init error:', err);
            targetElement.innerHTML = `<div class="fallback-ghost-char chinese-kaiti ${showGhostChar ? '' : 'hidden'}" style="font-family: 'KaiTi', 'STKaiti', '楷体', 'Kaiti SC', 'Ma Shan Zheng', serif;">${escapeHTML(validChar)}</div>`;
          }
        });
      } else {
        targetElement.innerHTML = `<div class="fallback-ghost-char chinese-kaiti ${showGhostChar ? '' : 'hidden'}" style="font-family: 'KaiTi', 'STKaiti', '楷体', 'Kaiti SC', 'Ma Shan Zheng', serif;">${escapeHTML(validChar)}</div>`;
      }
    }
  }

  function getCanvasCoords(e) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(rect.width, e.clientX - rect.left)),
      y: Math.max(0, Math.min(rect.height, e.clientY - rect.top))
    };
  }

  function handlePointerDown(e) {
    e.preventDefault();
    if (isStrokeAnimating) {
      stopStrokeAnimation();
      redrawCanvasFromStrokes();
    }
    if (writingHintFlashTimer) {
      clearTimeout(writingHintFlashTimer);
      writingHintFlashTimer = null;
      redrawCanvasFromStrokes();
    }

    isDrawing = true;
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch (err) {}

    const { x, y } = getCanvasCoords(e);
    lastX = x;
    lastY = y;
    currentStrokePoints = [{ x, y }];

    ctx.lineWidth = brushSizes[currentBrushIndex] || 10;
    ctx.strokeStyle = currentColor || '#ea580c';
    ctx.beginPath();
    ctx.arc(x, y, ctx.lineWidth / 2, 0, Math.PI * 2);
    ctx.fillStyle = ctx.strokeStyle;
    ctx.fill();
  }

  function handlePointerMove(e) {
    if (!isDrawing) return;
    e.preventDefault();
    const { x, y } = getCanvasCoords(e);
    currentStrokePoints.push({ x, y });

    ctx.beginPath();
    ctx.moveTo(lastX, lastY);
    ctx.lineTo(x, y);
    ctx.stroke();
    lastX = x;
    lastY = y;
  }

  function handlePointerUp(e) {
    if (!isDrawing) return;
    isDrawing = false;
    try {
      if (canvas.hasPointerCapture && canvas.hasPointerCapture(e.pointerId)) {
        canvas.releasePointerCapture(e.pointerId);
      }
    } catch (err) {}

    const strokeVectors = getCharacterStrokeVectors(activeWritingChar);
    const totalExpected = getAuthoritativeStrokeCount(activeWritingChar, strokeVectors);
    const strokeIdx = drawnStrokes.length;

    if (currentStrokePoints && currentStrokePoints.length > 0 && strokeIdx < totalExpected) {
      const evalResult = evaluateSingleStroke(currentStrokePoints, strokeIdx, activeWritingChar);
      const expectedVector = strokeVectors[strokeIdx] || { label: `Stroke ${strokeIdx + 1}` };

      // Strictly block incorrect or out-of-sequence stroke, erase ONLY the invalid line, and let learner retry immediately
      if (!evalResult.pass) {
        userMistakesCount++;
        consecutiveMistakesOnStep++;
        if (window.LinguaAudio) window.LinguaAudio.playChime(false);

        // Clear invalid stroke from canvas, leaving all previously accepted strokes intact
        redrawCanvasFromStrokes();

        const stepBar = document.getElementById('strokeOrderStepBar');
        const stepBadge = document.getElementById('strokeStepBadge');
        const stepHint = document.getElementById('strokeOrderHintText');
        const errTotalGlyphs = Number(activeWritingChar && activeWritingChar.totalGlyphs) || 1;
        const errCurGlyphIdx = Number(activeWritingChar && activeWritingChar.activeGlyphIndex) || 0;
        const errSlotPrefix = errTotalGlyphs >= 2 ? `Char ${errCurGlyphIdx + 1}/${errTotalGlyphs} · ` : '';
        if (stepBadge) stepBadge.textContent = `${errSlotPrefix}Stroke ${strokeIdx + 1} / ${totalExpected}`;
        if (stepHint) {
          stepHint.innerHTML = `<span style="color: #dc2626; font-weight: 700;">${evalResult.hint || `⚠️ Incorrect stroke! Draw: ${escapeHTML(expectedVector.label || `Stroke ${strokeIdx + 1}`)}`}</span>`;
        }
        if (stepBar) {
          stepBar.classList.add('is-error', 'stroke-error-shake');
          setTimeout(() => stepBar.classList.remove('stroke-error-shake'), 450);
        }
        const container = document.getElementById('canvasContainer');
        if (container) {
          container.classList.add('stroke-error-shake');
          setTimeout(() => container.classList.remove('stroke-error-shake'), 450);
        }

        // Visually highlight expected next stroke on the guide layer so learner can continue right away
        flashTargetStrokeHint(strokeIdx, expectedVector);
      } else {
        // ACCEPT STROKE: Keep user's exact handwritten stroke on canvas & advance step
        consecutiveMistakesOnStep = 0;
        if (window.LinguaAudio) window.LinguaAudio.playChime(true);
        drawnStrokes.push([...currentStrokePoints]);
        strokeScores.push(evalResult.score);

        redrawCanvasFromStrokes();
        updateStrokeBadgesUI(activeWritingChar);

        const nextIdx = drawnStrokes.length;
        const stepBar = document.getElementById('strokeOrderStepBar');
        const stepBadge = document.getElementById('strokeStepBadge');
        const stepHint = document.getElementById('strokeOrderHintText');
        const totalGlyphs = Number(activeWritingChar && activeWritingChar.totalGlyphs) || 1;
        const curGlyphIdx = Number(activeWritingChar && activeWritingChar.activeGlyphIndex) || 0;
        const isMultiWord = totalGlyphs >= 2;
        const slotPrefix = isMultiWord ? `Char ${curGlyphIdx + 1}/${totalGlyphs} · ` : '';
        if (stepBar) stepBar.classList.remove('is-error');

        if (nextIdx < totalExpected) {
          const nextVector = strokeVectors[nextIdx] || { label: `Stroke ${nextIdx + 1}` };
          if (stepBadge) stepBadge.textContent = `${slotPrefix}Stroke ${nextIdx + 1} / ${totalExpected}`;
          if (stepHint) {
            stepHint.innerHTML = `✅ Step ${strokeIdx + 1} Correct! Next: <strong class="chinese-kaiti" style="color: #ea580c;">${escapeHTML(nextVector.label || `Stroke ${nextIdx + 1}`)}</strong> (${escapeHTML(nextVector.direction || 'Follow stroke order')})`;
          }
        } else {
          const accuracy = Math.max(50, Math.round(strokeScores.reduce((a, b) => a + b, 0) / totalExpected));
          let snapshotUrl = '';
          try {
            if (canvas) snapshotUrl = canvas.toDataURL('image/png');
          } catch (_) {}
          const activeGlyphChar = (activeWritingChar && activeWritingChar.character) || '';
          const currentQueueSlot = activeWritingSlotQueue[curGlyphIdx] || {};
          activeWordSlotScores[curGlyphIdx] = {
            char: activeGlyphChar,
            wordText: currentQueueSlot.wordText || (activeWritingChar && activeWritingChar.word) || activeGlyphChar,
            score: accuracy,
            strokeScores: [...strokeScores],
            snapshotUrl,
            completed: true
          };

          const slotBtn = document.querySelector(`.writing-glyph-slot[data-glyph-index="${curGlyphIdx}"]`);
          if (slotBtn) {
            slotBtn.classList.add('is-done');
            const stEl = slotBtn.querySelector('.writing-glyph-slot-status');
            if (stEl) stEl.textContent = `✓ ${accuracy}%`;
          }
          const heroGlyphIdx = Number(currentQueueSlot.glyphIndexInWord) || 0;
          const heroGlyphEl = document.querySelector(`[data-hero-glyph-index="${heroGlyphIdx}"]`);
          if (heroGlyphEl) heroGlyphEl.classList.add('is-done');

          if (stepBar) stepBar.classList.add('is-complete');

          if (isMultiWord && curGlyphIdx < totalGlyphs - 1) {
            const nextGlyphIdx = curGlyphIdx + 1;
            const nextSlot = activeWritingSlotQueue[nextGlyphIdx] || {};
            const nextGlyph = nextSlot.glyph || (activeWritingChar.glyphs && activeWritingChar.glyphs[nextGlyphIdx]) || '';
            const nextWordSuffix =
              nextSlot.wordText && nextSlot.wordText !== currentQueueSlot.wordText && nextSlot.wordText !== nextGlyph
                ? ` (${escapeHTML(nextSlot.wordText)})`
                : '';
            if (stepBadge) stepBadge.textContent = `✓ Char ${curGlyphIdx + 1}/${totalGlyphs} Complete`;
            if (stepHint) {
              stepHint.innerHTML = `🎉 <strong>✓ "${escapeHTML(activeGlyphChar)}" Complete (${accuracy}%)</strong> · Moving to <strong class="chinese-kaiti">${escapeHTML(nextGlyph)}</strong>${nextWordSuffix}...`;
            }
            clearWritingAutoAdvanceTimer();
            writingAutoAdvanceTimer = setTimeout(() => {
              writingAutoAdvanceTimer = null;
              const prevScrollY = window.scrollY;
              activeWritingGlyphIndex = nextGlyphIdx;
              renderWritingSection(activeWritingLesson);
              if (Math.abs(window.scrollY - prevScrollY) > 4) {
                window.scrollTo(0, prevScrollY);
              }
            }, 750);
          } else {
            if (stepBadge) stepBadge.textContent = `${slotPrefix}Completed (${totalExpected} / ${totalExpected})`;
            if (stepHint) {
              stepHint.innerHTML = isMultiWord
                ? `🎉 <strong>All Characters Completed!</strong> Calculating your final score...`
                : `🎉 <strong>Character Completed!</strong> Great handwriting!`;
            }

            const slotList = Object.values(activeWordSlotScores).filter(s => s && s.completed);
            const wordAccuracy = isMultiWord && slotList.length
              ? Math.round(slotList.reduce((sum, s) => sum + (Number(s.score) || 0), 0) / totalGlyphs)
              : accuracy;

            if (activeWritingLesson && activeWritingLesson.id) {
              saveLessonProgressRecord(activeWritingLesson.id, wordAccuracy);
              markWorkspaceTabSessionSatisfied(activeWritingLesson.id, 'writing');
              refreshWorkspaceTabGatingUI(activeWritingLesson);
            }
            saveUserScore(isMultiWord ? Math.min(80, 15 * totalGlyphs) : 20);

            clearWritingAutoAdvanceTimer();
            writingAutoAdvanceTimer = setTimeout(() => {
              writingAutoAdvanceTimer = null;
              openPracticeResultModal(activeWritingWord || activeWritingChar, activeWritingLesson, activeWritingChars);
            }, 550);
          }
        }
      }
    }
    currentStrokePoints = [];
  }

  function handlePointerLeave(e) {
    if (!isDrawing) return;
    try {
      if (canvas && canvas.hasPointerCapture && canvas.hasPointerCapture(e.pointerId)) {
        return;
      }
    } catch (err) {}
    handlePointerUp(e);
  }

  function handlePointerCancel(e) {
    if (!isDrawing) return;
    isDrawing = false;
    try {
      if (canvas && canvas.hasPointerCapture && canvas.hasPointerCapture(e.pointerId)) {
        canvas.releasePointerCapture(e.pointerId);
      }
    } catch (err) {}
    currentStrokePoints = [];
    redrawCanvasFromStrokes();
  }

  // Update stroke live scores row & step indicator
  function updateStrokeBadgesUI(currentChar) {
    const strokeVectors = getCharacterStrokeVectors(currentChar);
    const totalExpected = getAuthoritativeStrokeCount(currentChar, strokeVectors);
    const stepBadge = document.getElementById('strokeStepBadge');
    const stepHint = document.getElementById('strokeOrderHintText');
    const liveScoresRow = document.getElementById('strokeLiveScoresRow');

    const totalGlyphs = Number(currentChar && currentChar.totalGlyphs) || 1;
    const curGlyphIdx = Number(currentChar && currentChar.activeGlyphIndex) || 0;
    const slotPrefix = totalGlyphs >= 2 ? `Char ${curGlyphIdx + 1}/${totalGlyphs} · ` : '';

    const nextStrokeNum = Math.min(drawnStrokes.length + 1, totalExpected);

    if (stepBadge) {
      stepBadge.textContent = drawnStrokes.length >= totalExpected
        ? `${slotPrefix}Completed (${totalExpected} / ${totalExpected})`
        : `${slotPrefix}Stroke ${nextStrokeNum} / ${totalExpected}`;
    }
    if (stepHint) {
      if (drawnStrokes.length >= totalExpected) {
        stepHint.innerHTML = '🎉 All strokes completed! Click Grade Writing to review.';
      } else {
        const nextVector = strokeVectors[nextStrokeNum - 1];
        if (nextVector && nextVector.label) {
          stepHint.innerHTML = `Draw stroke #${nextStrokeNum}: <span class="chinese-kaiti" style="font-family: 'KaiTi', 'STKaiti', '楷体', 'Kaiti SC', 'Ma Shan Zheng', serif; font-weight: 700; color: #ea580c;">${escapeHTML(nextVector.label)}</span>`;
        } else {
          stepHint.textContent = `Draw stroke #${nextStrokeNum}`;
        }
      }
    }

    if (liveScoresRow) {
      liveScoresRow.innerHTML = strokeScores.map(score => `
        <span class="stroke-live-badge" style="font-variant-numeric: tabular-nums;">${score}</span>
      `).join('');
    }
  }

  function clearCanvas(currentChar) {
    clearWritingAutoAdvanceTimer();
    clearCanvasSurface();
    drawnStrokes = [];
    strokeScores = [];
    currentStrokePoints = [];
    consecutiveMistakesOnStep = 0;

    if (currentHanziWriter) {
      try {
        currentHanziWriter.cancelQuiz();
        currentHanziWriter.hideCharacter();
        if (showGhostChar) {
          currentHanziWriter.showOutline();
        } else {
          currentHanziWriter.hideOutline();
        }
      } catch (e) {}
    }

    if (currentChar) {
      startStrokeWriting(currentChar, activeWritingLesson, activeWritingChars);
    }
  }

  if (typeof window !== 'undefined') {
    window.LinguaStrokeValidator = {
      getHanziPositioner,
      getCharacterStrokeVectors,
      getAuthoritativeStrokeCount,
      evaluateSingleStroke,
      scoreStrokeAgainstVector,
      registerCharData: function (ch, data) {
        if (ch && data && Array.isArray(data.medians)) {
          hanziCharDataCache[ch] = data;
        }
      }
    };
  }

  // =========================================================
  // --- SECTION 4: PRONUNCIATION CHECK (Web Speech API) ---
  // =========================================================

  // Strictly load Speaking / Pronunciation sentences from saved Admin / DB / Excel data only

  // State variables for Pronunciation Check
  let activePronunciationLesson = null;
  let activePronunciationSentences = [];
  let currentPronunciationIndex = 0;
  let activeSpeechRecognition = null;
  let isPronunciationRecording = false;
  let accumulatedPronunciationTranscript = '';
  let latestPronunciationInterim = '';
  let activePronunciationSentence = null;
  let userManuallyStoppedRecording = false;
  let pronunciationSessionScores = {};

  // Standard character to Pinyin dictionary lookup
  const HANZI_PINYIN_MAP = {
    "早": "zǎo", "上": "shang", "好": "hǎo", "今": "jīn", "天": "tiān", "气": "qì", "真": "zhēn",
    "您": "nín", "请": "qǐng", "问": "wèn", "洗": "xǐ", "手": "shǒu", "间": "jiān", "在": "zài",
    "哪": "nǎ", "里": "lǐ", "非": "fēi", "常": "cháng", "感": "gǎn", "谢": "xiè", "的": "de",
    "热": "rè", "心": "xīn", "帮": "bāng", "助": "zhù", "不": "bù", "客": "kè", "明": "míng",
    "见": "jiàn", "我": "wǒ", "叫": "jiào", "大": "dà", "卫": "wèi", "很": "hěn", "高": "gāo",
    "兴": "xìng", "认": "rèn", "识": "shi", "你": "nǐ", "是": "shì", "美": "měi", "国": "guó",
    "人": "rén", "目": "mù", "前": "qián", "北": "běi", "京": "jīng", "工": "gōng", "作": "zuò",
    "机": "jī", "号": "hào", "码": "mǎ", "一": "yī", "三": "sān", "八": "bā", "零": "líng",
    "二": "èr", "这": "zhè", "个": "gè", "件": "jiàn", "多": "duō", "少": "shǎo", "钱": "qián",
    "服": "fú", "务": "wù", "员": "yuán", "给": "gěi", "们": "men", "份": "fèn", "菜": "cài",
    "单": "dān", "点": "diǎn", "宫": "gōng", "保": "bǎo", "鸡": "jī", "丁": "dīng", "和": "hé",
    "水": "shuǐ", "饺": "jiǎo", "要": "yào", "放": "fàng", "辣": "là", "椒": "jiāo", "吃": "chī",
    "买": "mǎi", "可": "kě", "以": "yǐ", "用": "yòng", "微": "wēi", "信": "xìn", "支": "zhī",
    "付": "fù", "吗": "ma", "最": "zuì", "近": "jìn", "地": "dì", "铁": "tiě", "站": "zhàn",
    "怎": "zěn", "么": "me", "走": "zǒu", "向": "xiàng", "直": "zhí", "十": "shí", "字": "zì",
    "路": "lù", "口": "kǒu", "右": "yòu", "转": "zhuǎn", "张": "zhāng", "去": "qù", "海": "hǎi",
    "等": "děng", "座": "zuò", "带": "dài", "到": "dào", "家": "jiā", "酒": "jiǔ", "店": "diàn",
    "师": "shī", "傅": "fu", "王": "wáng", "总": "zǒng", "初": "chū", "次": "cì", "面": "miàn",
    "关": "guān", "照": "zhào", "司": "sī", "新": "xīn", "项": "xiàng", "企": "qǐ", "划": "huà",
    "方": "fāng", "案": "àn", "期": "qī", "双": "shuāng", "未": "wèi", "来": "lái", "有": "yǒu",
    "更": "gèng", "深": "shēn", "入": "rù", "合": "hé", "产": "chǎn", "品": "pǐn", "批": "pī",
    "商": "shāng", "量": "liang", "如": "rú", "果": "guǒ", "订": "dìng", "购": "gòu", "数": "shù",
    "翻": "fān", "倍": "bèi", "能": "néng", "否": "fǒu", "予": "yǔ", "百": "bǎi", "分": "fēn",
    "之": "zhī", "五": "wǔ", "折": "zhé", "扣": "kòu", "对": "duì", "本": "běn", "采": "cǎi",
    "同": "tóng", "条": "tiáo", "款": "kuǎn", "都": "dōu", "表": "biǎo", "示": "shì", "满": "mǎn",
    "意": "yì", "熊": "xióng", "猫": "māo", "兔": "tù", "蹦": "bèng", "跳": "tiào", "爱": "ài",
    "玩": "wán", "游": "yóu", "戏": "xì", "狗": "gǒu", "汪": "wāng", "喵": "miāo", "象": "xiàng",
    "鼻": "bí", "子": "zi", "长": "cháng", "颈": "jǐng", "鹿": "lù", "红": "hóng", "苹": "píng",
    "甜": "tián", "香": "xiāng", "动": "dòng", "物": "wù", "园": "yuán", "翠": "cuì", "绿": "lǜ",
    "竹": "zhú", "老": "lǎo", "虎": "hǔ", "威": "wēi", "风": "fēng", "凛": "lǐn", "帅": "shuài",
    "鲸": "jīng", "鱼": "yú", "色": "sè", "豚": "tún", "浪": "làng", "花": "huā", "跃": "yuè",
    "滚": "gǔn", "聪": "cōng", "年": "nián", "快": "kuài", "乐": "lè", "恭": "gōng", "喜": "xǐ",
    "发": "fā", "财": "cái", "包": "bāo", "拿": "ná", "全": "quán", "贴": "tiē", "春": "chūn",
    "联": "lián", "中": "zhōng", "秋": "qiū", "节": "jié", "月": "yuè", "饼": "bǐng", "嫦": "cháng",
    "娥": "é", "奔": "bēn", "传": "chuán", "说": "shuō", "流": "liú", "千": "qiān",
    "她": "tā", "了": "le", "烤": "kǎo", "鸭": "yā", "又": "yòu", "脆": "cuì",
    "碗": "wǎn", "米": "mǐ", "饭": "fàn", "盘": "pán", "下": "xià", "吧": "ba",
    "欢": "huān", "太": "tài", "味": "wèi", "道": "dào", "极": "jí", "皮": "pí",
    "卷": "juǎn", "葱": "cōng", "酱": "jiàng", "筷": "kuài", "晚": "wǎn",
    "友": "yǒu", "朋": "péng", "待": "dài", "招": "zhāo", "只": "zhī"
  };

  function getCharacterPinyin(char, fallbackSentencePinyin, idx) {
    if (HANZI_PINYIN_MAP[char]) return HANZI_PINYIN_MAP[char];
    if (fallbackSentencePinyin) {
      const words = fallbackSentencePinyin.replace(/[!,?.;:'"—\-]/g, '').trim().split(/\s+/);
      if (words[idx]) return words[idx].toLowerCase();
    }
    return '';
  }

  function getLessonPronunciationSentences(lesson) {
    if (!lesson) return [];
    const lessonId = String(lesson.id || '').trim().toLowerCase();

    // Strictly return only saved Pronunciation lines from Admin / DB / Excel
    const customPron = (allPronunciation || []).filter(
      p => isSameLessonId(p.lessonId || p.lesson_id, lessonId) && String(p.chinese || '').trim()
    );
    const stdSentences = customPron
      .slice()
      .sort((a, b) => (Number(a.order || a.order_num) || 0) - (Number(b.order || b.order_num) || 0))
      .map((p, idx) => ({
        id: firstNonEmptyVal(p.id, `pron_${idx + 1}_${shortExerciseHash(p.chinese || '')}`),
        isExtra: false,
        maxPoints: 10,
        chinese: String(p.chinese || '').trim(),
        pinyin: String(p.pinyin || '').trim(),
        meaning: String(p.meaning || '').trim(),
        focus: String(p.focus || lesson.title || 'Mandarin Speech').trim(),
        audioUrl: String(p.audioUrl || p.audio_url || p.audio || '').trim(),
        audioVoice: String(p.audioVoice || p.audio_voice || '').trim().toLowerCase() === 'male' ? 'male' : ''
      }));
    const extraPron = getBatchExtraForSkill(lesson, 'speaking')
      .filter((it) => !isExtraOpenAnswerItem(it) && String(it.targetText || it.question || '').trim())
      .map((it) => ({
        id: String(it.id || ''),
        isExtra: true,
        maxPoints: Number(it.maxPoints) > 0 ? Number(it.maxPoints) : 10,
        chinese: String(it.targetText || it.question || '').trim(),
        pinyin: String(it.pinyin || '').trim(),
        meaning: String(it.meaning || '').trim(),
        focus: String(it.coachTip || 'Batch Extra Speaking').trim(),
        audioUrl: safeStudentMediaUrl(it.audioUrl || ''),
        audioVoice: String(it.audioVoice || '').trim().toLowerCase() === 'male' ? 'male' : ''
      }));
    return stdSentences.concat(extraPron);
  }

  function stopPronunciationRecording(shouldEvaluate = false) {
    userManuallyStoppedRecording = true;
    isPronunciationRecording = false;

    const recToStop = activeSpeechRecognition;
    activeSpeechRecognition = null;

    // Capture combined transcript from both accumulated final chunks and active interim speech
    let finalTranscript = (accumulatedPronunciationTranscript + (latestPronunciationInterim ? ' ' + latestPronunciationInterim : '')).trim();

    if (recToStop) {
      try {
        // If finalTranscript is currently empty and evaluation is requested,
        // attach a flush listener so trailing speech buffer processed by stop() is not lost
        if (!finalTranscript && shouldEvaluate) {
          recToStop.onresult = (evt) => {
            let flushText = '';
            for (let i = evt.resultIndex; i < evt.results.length; ++i) {
              const trans = evt.results[i][0]?.transcript || '';
              if (trans) flushText += trans;
            }
            if (flushText) {
              finalTranscript = (finalTranscript + ' ' + flushText).trim();
            }
          };
        } else {
          recToStop.onresult = null;
        }
        recToStop.onend = null;
        recToStop.onerror = null;
        recToStop.onspeechend = null;
        recToStop.stop();
      } catch (e) {}
    }

    updatePronunciationMicUI(false);

    if (shouldEvaluate && activePronunciationSentence) {
      const sentenceToEval = activePronunciationSentence;
      const executeEvaluation = (transcript) => {
        const cleaned = (transcript || '').trim();
        if (cleaned) {
          evaluateAndRenderPronunciation(cleaned, sentenceToEval);
        } else {
          const hintEl = document.getElementById('pronMicStatusText');
          if (hintEl) {
            hintEl.textContent = '⚠️ No speech detected. Click the mic to try reading aloud again!';
          }
        }
      };

      if (finalTranscript) {
        executeEvaluation(finalTranscript);
      } else {
        const statusText = document.getElementById('pronMicStatusText');
        if (statusText) {
          statusText.innerHTML = '⏳ Evaluating pronunciation...';
        }
        setTimeout(() => {
          executeEvaluation(finalTranscript);
        }, 250);
      }
    }
  }

  // Converts Arabic numerals and percentages into Chinese characters
  function normalizeChineseNumbers(text, targetText) {
    if (!text || typeof text !== 'string') return '';
    let result = text;

    const DIGIT_MAP = {
      '0': '零', '1': '一', '2': '二', '3': '三', '4': '四',
      '5': '五', '6': '六', '7': '七', '8': '八', '9': '九',
      '０': '零', '１': '一', '２': '二', '３': '三', '４': '四',
      '５': '五', '６': '六', '７': '七', '８': '八', '９': '九'
    };

    function integerToChinese(num) {
      const n = parseInt(num, 10);
      if (isNaN(n)) return '';
      if (n === 0) return '零';
      if (n <= 10) return ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'][n];
      if (n < 20) return '十' + (n % 10 !== 0 ? ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'][n % 10] : '');
      if (n < 100) {
        const tens = Math.floor(n / 10);
        const ones = n % 10;
        return DIGIT_MAP[tens] + '十' + (ones !== 0 ? DIGIT_MAP[ones] : '');
      }
      if (n < 1000) {
        const hundreds = Math.floor(n / 100);
        const remainder = n % 100;
        let str = DIGIT_MAP[hundreds] + '百';
        if (remainder === 0) return str;
        if (remainder < 10) return str + '零' + DIGIT_MAP[remainder];
        const tens = Math.floor(remainder / 10);
        const ones = remainder % 10;
        return str + DIGIT_MAP[tens] + '十' + (ones !== 0 ? DIGIT_MAP[ones] : '');
      }
      return String(num).split('').map(d => DIGIT_MAP[d] || d).join('');
    }

    // 1. Handle percentages: e.g. 5% or %5 or 百分之 5
    result = result.replace(/(\d+(?:\.\d+)?)\s*%/g, (_, num) => {
      return '百分之' + (num.includes('.') 
        ? num.split('.').map(p => integerToChinese(p)).join('点') 
        : integerToChinese(num));
    });
    result = result.replace(/%\s*(\d+(?:\.\d+)?)/g, (_, num) => {
      return '百分之' + (num.includes('.') 
        ? num.split('.').map(p => integerToChinese(p)).join('点') 
        : integerToChinese(num));
    });

    // 2. Remove hyphens/dashes or spaces between digits (e.g. 138-0012 -> 1380012)
    result = result.replace(/(?<=[0-9０-９])[-–—\s]+(?=[0-9０-９])/g, '');

    // 3. Check if target text uses compound numbers or individual digits
    const targetHasCompound = targetText && /[十百千万]/.test(targetText);
    const targetHasDigits = targetText && /[零一二三四五六七八九]/.test(targetText);

    if (targetHasCompound && !targetHasDigits) {
      result = result.replace(/\b(\d+)\b/g, (_, num) => integerToChinese(num));
    } else {
      result = result.replace(/[0-9０-９]/g, (char) => DIGIT_MAP[char] || char);
    }

    return result;
  }

  function updatePronunciationMicUI(recording) {
    const consoleEl = document.getElementById('pronMicConsole');
    const statusText = document.getElementById('pronMicStatusText');
    const micBtn = document.getElementById('btnPronRecord');
    const interimBox = document.getElementById('pronInterimBox');
    const interimText = document.getElementById('pronInterimText');

    if (consoleEl) {
      consoleEl.classList.toggle('is-recording', recording);
    }
    if (micBtn) {
      micBtn.setAttribute('title', recording ? 'Click to finish & check score' : 'Click to Read Aloud');
      micBtn.setAttribute('aria-label', recording ? 'Finish recording and evaluate pronunciation' : 'Start recording pronunciation');
      micBtn.innerHTML = recording ? '⏹️' : '🎙️';
    }
    if (statusText) {
      statusText.innerHTML = recording ? '🔴 Listening... Click to Finish &amp; Check Score' : '🎙️ Click to Read Aloud';
    }
    if (interimBox) {
      interimBox.style.display = recording ? 'inline-block' : 'none';
      if (recording && interimText) {
        const rawDisplay = (accumulatedPronunciationTranscript + (latestPronunciationInterim ? ' ' + latestPronunciationInterim : '')).trim();
        const targetStr = activePronunciationSentence ? activePronunciationSentence.chinese : '';
        const currentDisplay = normalizeChineseNumbers(rawDisplay, targetStr);
        interimText.textContent = currentDisplay
          ? `Listening: "${currentDisplay}" (Click mic when done)`
          : 'Listening... Speak in Mandarin now (Click mic when done)';
      }
    }
  }

  function startSpeechRecognitionSession() {
    if (!isPronunciationRecording || userManuallyStoppedRecording) return;
    const SpeechRecClass = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecClass) return;

    try {
      if (window.speechSynthesis) window.speechSynthesis.cancel();
      const rec = new SpeechRecClass();
      rec.lang = 'zh-CN';
      rec.continuous = true;
      rec.interimResults = true;
      rec.maxAlternatives = 3;

      activeSpeechRecognition = rec;

      rec.onresult = (evt) => {
        let interim = '';
        for (let i = evt.resultIndex; i < evt.results.length; ++i) {
          const trans = evt.results[i][0].transcript || '';
          if (evt.results[i].isFinal) {
            accumulatedPronunciationTranscript += trans;
          } else {
            interim += trans;
          }
        }
        latestPronunciationInterim = interim;
        const interimText = document.getElementById('pronInterimText');
        if (interimText) {
          const rawDisplay = (accumulatedPronunciationTranscript + (interim ? ' ' + interim : '')).trim();
          const targetStr = activePronunciationSentence ? activePronunciationSentence.chinese : '';
          const display = normalizeChineseNumbers(rawDisplay, targetStr);
          interimText.textContent = display
            ? `Listening: "${display}" (Click mic when done)`
            : 'Listening... Speak in Mandarin now (Click mic when done)';
        }
      };

      rec.onerror = (evt) => {
        // 'no-speech' is common when pausing - do NOT abort if user is still recording!
        if (evt.error === 'no-speech') {
          return;
        }
        console.warn('Speech recognition notice:', evt.error);
        if (evt.error === 'not-allowed') {
          stopPronunciationRecording(false);
          const hintEl = document.getElementById('pronMicStatusText');
          if (hintEl) {
            hintEl.textContent = '⚠️ Microphone permission denied. Please allow mic in browser settings.';
          }
        }
      };

      // Ensure browser engine does not stop automatically on pauses
      rec.onspeechend = null;

      rec.onend = () => {
        // If user hasn't clicked stop and recording is still marked active,
        // automatically restart the session so pauses never stop the recording!
        if (isPronunciationRecording && !userManuallyStoppedRecording) {
          setTimeout(() => {
            if (isPronunciationRecording && !userManuallyStoppedRecording) {
              startSpeechRecognitionSession();
            }
          }, 100);
        }
      };

      rec.start();
    } catch (err) {
      console.warn("Speech recognition session start error:", err);
      if (isPronunciationRecording && !userManuallyStoppedRecording) {
        setTimeout(() => {
          if (isPronunciationRecording && !userManuallyStoppedRecording) {
            startSpeechRecognitionSession();
          }
        }, 300);
      }
    }
  }

  // Pure Client-side Speech Recognition with zh-CN - Manual Toggle Control
  function togglePronunciationRecording(currentSentence) {
    if (isPronunciationRecording) {
      // User clicked again to finish speaking and evaluate!
      stopPronunciationRecording(true);
      return;
    }

    const SpeechRecClass = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecClass) {
      const hint = document.getElementById('pronMicStatusText');
      if (hint) {
        hint.innerHTML = '⚠️ Web Speech API not supported in this browser. Please use Chrome, Edge, or Safari, or test with the input below.';
      }
      return;
    }

    // Immediately hide and clear previous feedback card on retry or new recording
    const feedbackBox = document.getElementById('pronFeedbackContainer');
    if (feedbackBox) {
      feedbackBox.style.display = 'none';
      feedbackBox.innerHTML = '';
    }

    // Initialize recording session
    activePronunciationSentence = currentSentence;
    accumulatedPronunciationTranscript = '';
    latestPronunciationInterim = '';
    userManuallyStoppedRecording = false;
    isPronunciationRecording = true;
    updatePronunciationMicUI(true);

    startSpeechRecognitionSession();
  }

  // Word-by-word sequence alignment and pronunciation scoring
  function calculatePronunciationAccuracy(targetText, heardText, targetPinyin) {
    // Normalize spoken numbers and digits into standard Chinese characters
    const normalizedHeard = normalizeChineseNumbers(heardText, targetText);

    // Strip non-Hanzi and punctuation symbols for clean alignment
    const cleanTarget = (targetText || '').replace(/[\s\p{P}\p{S}]/gu, '');
    const cleanHeard = (normalizedHeard || '').replace(/[\s\p{P}\p{S}]/gu, '');

    const targetChars = Array.from(cleanTarget);
    const heardChars = Array.from(cleanHeard);

    if (targetChars.length === 0) {
      return { score: 100, matches: [], cleanTarget, cleanHeard };
    }

    if (heardChars.length === 0) {
      const matches = targetChars.map((char, idx) => ({
        char,
        pinyin: getCharacterPinyin(char, targetPinyin, idx),
        status: 'miss',
        heardChar: ''
      }));
      return { score: 0, matches, matchCount: 0, targetLength: targetChars.length, cleanTarget, cleanHeard };
    }

    // Equivalent characters (e.g. 幺 for 一 in phone numbers, 两 for 二, 〇 for 零)
    function areCharsEquivalent(tc, hc) {
      if (!tc || !hc) return false;
      if (tc === hc) return true;
      if ((tc === '一' && hc === '幺') || (tc === '幺' && hc === '一')) return true;
      if ((tc === '二' && hc === '两') || (tc === '两' && hc === '二')) return true;
      if ((tc === '零' && hc === '〇') || (tc === '〇' && hc === '零')) return true;
      return false;
    }

    // Longest Common Subsequence dynamic programming table
    const m = targetChars.length;
    const n = heardChars.length;
    const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));

    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        if (areCharsEquivalent(targetChars[i - 1], heardChars[j - 1])) {
          dp[i][j] = dp[i - 1][j - 1] + 1;
        } else {
          dp[i][j] = Math.max(dp[i - 1][j], dp[i][j - 1]);
        }
      }
    }

    // Backtrack to identify aligned matching characters
    const alignedTargetIndices = new Set();
    let i = m, j = n;
    while (i > 0 && j > 0) {
      if (areCharsEquivalent(targetChars[i - 1], heardChars[j - 1])) {
        alignedTargetIndices.add(i - 1);
        i--;
        j--;
      } else if (dp[i - 1][j] >= dp[i][j - 1]) {
        i--;
      } else {
        j--;
      }
    }

    // Common Chinese homophones / near matches
    const HOMOPHONE_SETS = [
      ['在', '再'], ['做', '作', '坐', '座'], ['他', '她', '它'],
      ['的', '得', '地'], ['以', '已'], ['向', '相'], ['只', '支'],
      ['好', '号'], ['要', '药'], ['车', '彻'], ['直', '只'],
      ['一', '幺'], ['二', '两'], ['零', '〇']
    ];

    function isNearMatch(tc, hc) {
      if (!tc || !hc) return false;
      return HOMOPHONE_SETS.some(set => set.includes(tc) && set.includes(hc));
    }

    // Build word-by-word evaluation cards
    let matchCount = 0;
    let closeCount = 0;

    const matches = targetChars.map((char, idx) => {
      const pinyin = getCharacterPinyin(char, targetPinyin, idx);
      if (alignedTargetIndices.has(idx)) {
        matchCount++;
        return { char, pinyin, status: 'match', heardChar: char };
      }

      // Check if character was near-match or spoken in approximate position
      const heardChar = heardChars[idx] || '';
      if (isNearMatch(char, heardChar)) {
        closeCount++;
        return { char, pinyin, status: 'close', heardChar };
      }

      return { char, pinyin, status: 'miss', heardChar };
    });

    const rawScore = Math.round(((matchCount * 1.0 + closeCount * 0.6) / targetChars.length) * 100);
    const score = Math.max(0, Math.min(100, rawScore));

    return {
      score,
      matches,
      matchCount,
      closeCount,
      targetLength: targetChars.length,
      cleanTarget,
      cleanHeard
    };
  }

  function evaluateAndRenderPronunciation(spokenText, sentence) {
    if (!sentence) return;
    const result = calculatePronunciationAccuracy(sentence.chinese, spokenText, sentence.pinyin);

    // Save score in session map
    const scoreKey = `${activePronunciationLesson ? activePronunciationLesson.id : 'lesson'}_${currentPronunciationIndex}`;
    if (!pronunciationSessionScores[scoreKey] || result.score > pronunciationSessionScores[scoreKey]) {
      pronunciationSessionScores[scoreKey] = result.score;
    }

    if (activePronunciationLesson && result.score >= 70) {
      saveUserScore(activePronunciationLesson.id, 'pronunciation', result.score);
    }

    const pronLessonId = (activePronunciationLesson && activePronunciationLesson.id) || (activeLesson && activeLesson.id) || '';
    if (pronLessonId) {
      const missedMatches = Array.isArray(result.matches) ? result.matches.filter((m) => m.status === 'miss') : [];
      const firstMiss = missedMatches[0] || (result.score < 70 && Array.isArray(result.matches) ? result.matches.find((m) => m.status === 'close') : null);
      trackLessonSkillExercise({
        lessonId: pronLessonId,
        skill: 'speaking',
        attemptedDelta: 1,
        correctDelta: result.score >= 70 ? 1 : 0,
        scorePct: result.score,
        completed: result.score >= 60,
        missedItem: firstMiss
          ? {
              text: String(firstMiss.char || sentence.chinese || '').trim().slice(0, 40),
              pinyin: String(firstMiss.pinyin || sentence.pinyin || '').trim().slice(0, 80),
              meaning: String(sentence.meaning || '').trim().slice(0, 120)
            }
          : null
      });
      missedMatches.slice(1, 3).forEach((extraMiss) => {
        trackLessonSkillExercise({
          lessonId: pronLessonId,
          skill: 'speaking',
          attemptedDelta: 0,
          correctDelta: 0,
          scorePct: result.score,
          missedItem: {
            text: String(extraMiss.char || '').trim().slice(0, 40),
            pinyin: String(extraMiss.pinyin || '').trim().slice(0, 80)
          }
        });
      });
    }

    // Audio chime feedback
    if (result.score >= 80) {
      playSound('correct');
    } else {
      playSound('click');
    }

    renderPronunciationFeedback(result, sentence);
    updatePronunciationNavDots();
    if (pronLessonId) {
      submitLessonExerciseAnswer({
        lessonId: pronLessonId,
        lessonTitle: (activePronunciationLesson && activePronunciationLesson.title) || (activeLesson && activeLesson.title) || '',
        exerciseSource: sentence.isExtra ? 'extra' : 'standard',
        exerciseId: String(sentence.id || `pron_${currentPronunciationIndex + 1}`),
        skill: 'speaking',
        exerciseType: 'pronunciation',
        questionSnapshot: String(sentence.chinese || sentence.meaning || 'Speaking practice').slice(0, 600),
        studentAnswer: String(result.cleanHeard || spokenText || '').slice(0, 2000),
        pronunciationScore: result.score,
        isCorrect: result.score >= 70,
        isOpenAnswer: false,
        maxPoints: Number(sentence.maxPoints) > 0 ? Number(sentence.maxPoints) : 10
      });
      markWorkspaceTabSessionSatisfied(pronLessonId, 'speaking');
      refreshWorkspaceTabGatingUI(activePronunciationLesson || activeLesson);
    }

    const isLastSentence = currentPronunciationIndex >= activePronunciationSentences.length - 1;
    if (
      isLastSentence &&
      result.score >= 60 &&
      activePronunciationLesson &&
      !autoReviewedLessons.has(activePronunciationLesson.id)
    ) {
      autoReviewedLessons.add(activePronunciationLesson.id);
      const finishedLesson = activePronunciationLesson;
      setTimeout(() => {
        if (activeLesson && activeLesson.id === finishedLesson.id) {
          completeCurriculumLesson(finishedLesson, { score: result.score });
        }
      }, 650);
    }
  }

  function renderPronunciationFeedback(result, sentence) {
    const feedbackBox = document.getElementById('pronFeedbackContainer');
    if (!feedbackBox) return;

    const pronAudioUrl = String(sentence.audioUrl || '').trim();
    let scoreClass = 'score-needs-work';
    let fillClass = 'fill-needs-work';
    let titleMsg = '加油！Keep Practicing!';
    let detailMsg = pronAudioUrl
      ? 'Listen to the uploaded audio and practice the highlighted red characters.'
      : 'Review your character breakdown and practice the highlighted red characters.';

    if (result.score >= 90) {
      scoreClass = 'score-excellent';
      fillClass = 'fill-excellent';
      titleMsg = '太棒了！Outstanding! 🌟';
      detailMsg = 'Fluent, accurate tones with near-native Mandarin cadence!';
    } else if (result.score >= 75) {
      scoreClass = 'score-good';
      fillClass = 'fill-good';
      titleMsg = '很好！Very Good! 👍';
      detailMsg = 'Clear articulation and strong rhythm. Minor adjustments on missed words.';
    } else if (result.score >= 60) {
      scoreClass = 'score-fair';
      fillClass = 'fill-fair';
      titleMsg = '不错！Good Effort! 💡';
      detailMsg = 'Understandable phrasing. Pay close attention to tone inflections.';
    }

    // Character cards markup
    const charCardsHtml = result.matches.map(m => {
      let badgeLabel = '✓ Match';
      if (m.status === 'close') badgeLabel = '~ Close';
      if (m.status === 'miss') badgeLabel = '✗ Check';

      return `
        <div class="pron-char-card ${m.status}" data-char="${escapeHTML(m.char)}">
          <span class="pron-char-pinyin">${escapeHTML(m.pinyin || '')}</span>
          <span class="pron-char-text chinese-kaiti">${escapeHTML(m.char)}</span>
          <span class="pron-char-badge">${badgeLabel}</span>
        </div>
      `;
    }).join('');

    const isLastSentence = currentPronunciationIndex >= activePronunciationSentences.length - 1;

    feedbackBox.innerHTML = `
      <div class="pron-score-hero">
        <div class="pron-score-pill-wrap">
          <div class="pron-score-pill ${scoreClass}">
            <span>${result.score}</span><span class="unit">%</span>
          </div>
          <div class="pron-score-details">
            <h3>${titleMsg}</h3>
            <p>${detailMsg}</p>
          </div>
        </div>
        ${
          pronAudioUrl
            ? `<div class="pron-audio-controls">
                 <button type="button" class="btn-pron-audio" id="btnPronListenTarget">
                   <span>🔊 Native Audio</span>
                 </button>
               </div>`
            : ''
        }
      </div>

      <div class="pron-progress-meter" role="progressbar" aria-valuenow="${result.score}" aria-valuemin="0" aria-valuemax="100">
        <div class="pron-progress-fill ${fillClass}" style="width: ${result.score}%;"></div>
      </div>

      <div class="pron-breakdown-heading">
        <h4><span>🎯 Word-by-Word Pronunciation Accuracy:</span></h4>
        <div class="pron-breakdown-legend">
          <span class="pron-legend-item"><span class="pron-legend-dot green"></span> Match</span>
          <span class="pron-legend-item"><span class="pron-legend-dot amber"></span> Near</span>
          <span class="pron-legend-item"><span class="pron-legend-dot red"></span> Missed</span>
        </div>
      </div>

      <div class="pron-char-cards-grid">
        ${charCardsHtml}
      </div>

      <div class="pron-compare-box">
        <div class="pron-compare-row">
          <span class="pron-compare-label">Target Text:</span>
          <span class="pron-compare-val chinese-kaiti" style="font-family: 'KaiTi', '楷体', serif; color: #ea580c;">${escapeHTML(sentence.chinese)}</span>
        </div>
        <div class="pron-compare-row">
          <span class="pron-compare-label">Microphone Heard:</span>
          <span class="pron-compare-val chinese-kaiti" style="font-family: 'KaiTi', '楷体', serif;">${escapeHTML(result.cleanHeard || '(No speech transcribed)')}</span>
        </div>
      </div>

      <div class="pron-actions-row">
        <button type="button" class="btn-pron-retry" id="btnPronRetry">
          <span>↺ Try Again</span>
        </button>
        <button type="button" class="btn-pron-next" id="btnPronNextSentence">
          <span>${isLastSentence ? '★ Finish Practice →' : 'Next Sentence →'}</span>
        </button>
      </div>
    `;

    feedbackBox.style.display = 'block';

    const btnListen = document.getElementById('btnPronListenTarget');
    if (btnListen && (pronAudioUrl || sentence.chinese)) {
      btnListen.onclick = () => playUploadedAudioUrl(pronAudioUrl, 1.0, null, sentence.chinese || '');
    }

    const btnRetry = document.getElementById('btnPronRetry');
    if (btnRetry) {
      btnRetry.onclick = () => {
        feedbackBox.style.display = 'none';
        feedbackBox.innerHTML = '';
        togglePronunciationRecording(sentence);
      };
    }

    const btnNext = document.getElementById('btnPronNextSentence');
    if (btnNext) {
      btnNext.onclick = () => {
        if (!isLastSentence) {
          switchPronunciationSentence(currentPronunciationIndex + 1);
        } else if (activePronunciationLesson) {
          completeCurriculumLesson(activePronunciationLesson, { score: result.score });
        } else {
          switchPronunciationSentence(0);
        }
      };
    }
  }

  function updatePronunciationNavDots() {
    const pillsWrap = document.getElementById('pronNavPills');
    if (!pillsWrap) return;

    pillsWrap.querySelectorAll('.pron-dot-btn').forEach((btn, idx) => {
      const scoreKey = `${activePronunciationLesson ? activePronunciationLesson.id : 'lesson'}_${idx}`;
      const bestScore = pronunciationSessionScores[scoreKey];
      btn.classList.toggle('active', idx === currentPronunciationIndex);
      btn.classList.toggle('completed', bestScore !== undefined && bestScore >= 70);
    });
  }

  function switchPronunciationSentence(index) {
    if (!activePronunciationSentences || !activePronunciationSentences.length) return;
    stopPronunciationRecording();

    currentPronunciationIndex = Math.max(0, Math.min(activePronunciationSentences.length - 1, index));
    renderCurrentPronunciationCard();
  }

  function renderCurrentPronunciationCard() {
    const sentence = activePronunciationSentences[currentPronunciationIndex];
    if (!sentence) return;

    // Update Top Badges & Progress
    const badgeStep = document.getElementById('pronBadgeStep');
    if (badgeStep) {
      badgeStep.textContent = `Sentence ${currentPronunciationIndex + 1} of ${activePronunciationSentences.length}`;
    }

    const topicBadge = document.getElementById('pronBadgeTopic');
    if (topicBadge) {
      const labelTxt = sentence.focus || (activePronunciationLesson ? activePronunciationLesson.title : 'Mandarin Speech');
      topicBadge.innerHTML = `${escapeHTML(labelTxt)}${sentence.isExtra ? ' <span class="lp-extra-tag">Batch Extra</span>' : ''}`;
    }

    // Update Target Card Content
    const pinyinEl = document.getElementById('pronTargetPinyin');
    const chineseEl = document.getElementById('pronTargetChinese');
    const meaningEl = document.getElementById('pronTargetMeaning');

    if (pinyinEl) pinyinEl.textContent = sentence.pinyin || '';
    if (chineseEl) chineseEl.textContent = sentence.chinese || '';
    if (meaningEl) meaningEl.textContent = sentence.meaning ? `"${sentence.meaning}"` : '';

    const pronAudioControls = document.getElementById('pronAudioControls');
    if (pronAudioControls) {
      pronAudioControls.hidden = !(String(sentence.audioUrl || '').trim() || String(sentence.chinese || '').trim());
    }

    // Reset Mic UI & Hide Feedback from previous sentence
    updatePronunciationMicUI(false);
    const feedbackBox = document.getElementById('pronFeedbackContainer');
    if (feedbackBox) feedbackBox.style.display = 'none';

    updatePronunciationNavDots();

    // Check if user already scored this sentence in current session
    const scoreKey = `${activePronunciationLesson ? activePronunciationLesson.id : 'lesson'}_${currentPronunciationIndex}`;
    const previousScore = pronunciationSessionScores[scoreKey];
    if (previousScore !== undefined) {
      // Re-evaluate with previous best transcript
      const result = calculatePronunciationAccuracy(sentence.chinese, sentence.chinese, sentence.pinyin);
      result.score = previousScore;
      renderPronunciationFeedback(result, sentence);
    }
  }

  // --- Make Sentences Speaking Practice Helpers ---
  function parseSpeakingTargetWordsClient(raw) {
    if (Array.isArray(raw)) {
      return raw.map((w) => String(w || '').trim()).filter(Boolean);
    }
    const text = String(raw || '').trim();
    if (!text) return [];
    const seen = new Set();
    return text
      .split(/[\n,，、;；/|]+/)
      .map((s) => s.trim())
      .filter((s) => {
        if (!s) return false;
        const k = s.toLowerCase();
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
  }

  function getLessonSpeakMakeSentenceExercises(lesson) {
    if (!lesson) return [];
    const lid = lesson.id;
    const standard = allExercises.filter(
      (ex) =>
        isSameLessonId(ex.lessonId || ex.lesson_id, lid) &&
        String(ex.type || '').trim().toLowerCase() === 'speak-make-sentence'
    );
    const extra = getBatchExtraForSkill(lesson, 'speaking')
      .filter((it) => !isExtraOpenAnswerItem(it) && String(it.type || '').trim().toLowerCase() === 'speak-make-sentence')
      .map(mapExtraExerciseToNormalized);
    return normalizeLessonExercises(lesson, standard.concat(extra));
  }

  function groupSpeakMakeSentenceForDisplay(items) {
    const groups = [];
    const byExplicitKey = new Map();
    let lastLegacy = null;
    (Array.isArray(items) ? items : []).forEach((item) => {
      const gId = String(item.groupId || '').trim();
      const gTitle = String(item.groupTitle || '').trim();
      if (gId) {
        const key = gId.toLowerCase();
        let grp = byExplicitKey.get(key);
        if (!grp) {
          grp = {
            groupId: gId,
            groupTitle: gTitle || 'Make sentences with the following words.',
            items: []
          };
          byExplicitKey.set(key, grp);
          groups.push(grp);
        } else if (!grp.groupTitle && gTitle) {
          grp.groupTitle = gTitle;
        }
        grp.items.push(item);
        lastLegacy = null;
      } else {
        if (lastLegacy) {
          lastLegacy.items.push(item);
        } else {
          const grp = {
            groupId: `legacy-speak-${groups.length + 1}`,
            groupTitle: gTitle || 'Make sentences with the following words.',
            items: [item]
          };
          groups.push(grp);
          lastLegacy = grp;
        }
      }
    });
    return groups;
  }

  function formatSpeakTimer(totalSec) {
    const sec = Math.max(0, Math.floor(Number(totalSec) || 0));
    const m = String(Math.floor(sec / 60)).padStart(2, '0');
    const s = String(sec % 60).padStart(2, '0');
    return `${m}:${s}`;
  }

  function stopActiveSpeakSentenceRecorder({ cancel = false } = {}) {
    if (!activeSpeakingRecorder) return;
    const rec = activeSpeakingRecorder;
    activeSpeakingRecorder = null;
    if (rec.timerId) {
      clearInterval(rec.timerId);
      rec.timerId = null;
    }
    rec.cancelled = Boolean(cancel);
    try {
      if (rec.mediaRecorder && rec.mediaRecorder.state !== 'inactive') {
        rec.mediaRecorder.stop();
      }
    } catch (_) {}
    try {
      if (rec.stream) {
        rec.stream.getTracks().forEach((t) => t.stop());
      }
    } catch (_) {}
    if (typeof rec.onStopUi === 'function') {
      try { rec.onStopUi(cancel); } catch (_) {}
    }
    if (cancel && deferredPronunciationRefreshPending && activeLesson && !activeSpeakingRecorder) {
      deferredPronunciationRefreshPending = false;
      setTimeout(() => {
        if (activeLesson && !activeSpeakingRecorder) {
          renderPronunciationSection(activeLesson);
        }
      }, 0);
    }
  }

  function blobToBase64Audio(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const res = String(reader.result || '');
        const comma = res.indexOf(',');
        resolve(comma >= 0 ? res.slice(comma + 1) : res);
      };
      reader.onerror = () => reject(new Error('Could not read recorded audio.'));
      reader.readAsDataURL(blob);
    });
  }

  function resolveSpeakSentenceRecord(ex, idx) {
    const exSource = ex.isExtra ? 'extra' : 'standard';
    const stableOrder = Number(ex.order) > 0 ? Number(ex.order) : idx + 1;
    const stableId = getStableExerciseId(ex, 'speaking-make-sentence', stableOrder);
    const subKey = getExerciseSubmissionKey(exSource, stableId);
    const serverSub = myExerciseSubmissionsByKey[subKey] || null;
    const localRec = localSpeakingStateByKey[subKey] || null;
    let activeRec = localRec || serverSub || null;
    if (serverSub && localRec) {
      if (serverSub.status === 'graded' || String(serverSub.updatedAt || '') >= String(localRec.updatedAt || '')) {
        activeRec = serverSub;
      }
    }
    return { exSource, stableId, subKey, activeRec };
  }

  function buildSpeakSentenceResultCardHTML(record, sampleSentence, explanation) {
    if (!record) return '';
    const isTeacherOverride =
      record.status === 'graded' ||
      String(record.gradingSource || '').toLowerCase() === 'teacher_override' ||
      (record.teacherScore !== null && record.teacherScore !== undefined);
    const maxPts = Number(record.maxPoints) > 0 ? Number(record.maxPoints) : 100;
    const scorePct =
      record.scorePct !== null && record.scorePct !== undefined && Number.isFinite(Number(record.scorePct))
        ? Math.max(0, Math.min(100, Math.round(Number(record.scorePct))))
        : record.pronunciationScore !== null && record.pronunciationScore !== undefined && Number.isFinite(Number(record.pronunciationScore))
        ? Math.max(0, Math.min(100, Math.round(Number(record.pronunciationScore))))
        : isTeacherOverride && record.teacherScore !== null && record.teacherScore !== undefined
        ? Math.max(0, Math.min(100, Math.round((Number(record.teacherScore) / maxPts) * 100)))
        : null;
    const verdictKey =
      record.verdict ||
      (scorePct === null
        ? 'pending'
        : scorePct >= 85
        ? 'correct'
        : scorePct >= 40
        ? 'partially_correct'
        : 'incorrect');
    const vStyle = formatTranslateVerdictUI(verdictKey);
    const sourceText = isTeacherOverride
      ? `Teacher Override${record.gradedByName ? ` (${record.gradedByName})` : ''}`
      : formatTranslateSourceLabel(record.gradingSource || (record.status === 'pending_review' ? 'pending_teacher' : 'ai_graded'));
    const transcript = String(record.transcript || record.studentAnswer || '').trim();
    const usedWords = parseSpeakingTargetWordsClient(record.usedWords || []);
    const missingWords = parseSpeakingTargetWordsClient(record.missingWords || []);
    const savedAudioRaw = safeStudentMediaUrl(record.studentAudioUrl || '');
    const savedAudioSrc = savedAudioRaw ? backendAssetUrl(savedAudioRaw) : '';
    const refSample = String(sampleSentence || record.referenceAnswer || '').trim();

    return `
      <div class="lp-speak-result" style="background:${vStyle.bg}; border-color:${vStyle.border};">
        <div class="lp-speak-result-head">
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <strong style="font-size:0.9rem; color:${vStyle.color}; font-variant-numeric:tabular-nums;">${escapeHTML(vStyle.label)}${scorePct !== null ? ` · ${scorePct}%` : ''}</strong>
            <span class="lp-speak-source-tag">${escapeHTML(sourceText)}</span>
          </div>
          ${record.warning ? `<span style="font-size:0.76rem; color:#9a3412;">${escapeHTML(record.warning)}</span>` : ''}
        </div>

        ${
          savedAudioSrc
            ? `<div class="lp-speak-saved-audio">
                 <span class="lp-speak-saved-audio-label">Your Saved Recording</span>
                 <audio controls preload="metadata" src="${escapeHTML(savedAudioSrc)}" data-lp-media-raw="${escapeHTML(savedAudioRaw)}" style="width:100%; height:36px;"></audio>
               </div>`
            : ''
        }

        ${
          transcript && !transcript.startsWith('[Voice recording')
            ? `<div class="lp-speak-transcript"><strong>What AI Heard:</strong> ${escapeHTML(transcript)}</div>`
            : transcript
            ? `<div class="lp-speak-transcript">${escapeHTML(transcript)}</div>`
            : ''
        }

        ${
          usedWords.length || missingWords.length
            ? `<div class="lp-speak-word-audit">
                 ${usedWords.length ? `<span class="lp-speak-used">Used: ${escapeHTML(usedWords.join(', '))}</span>` : ''}
                 ${missingWords.length ? `<span class="lp-speak-missing">Missing: ${escapeHTML(missingWords.join(', '))}</span>` : ''}
               </div>`
            : ''
        }

        ${
          record.teacherFeedback
            ? `<div class="lp-speak-teacher-note">
                 <div class="lp-speak-teacher-note-label">Teacher Feedback${record.gradedByName ? ` (${escapeHTML(record.gradedByName)})` : ''}</div>
                 <div>${escapeHTML(record.teacherFeedback)}</div>
               </div>`
            : ''
        }

        ${
          record.aiFeedback
            ? `<div class="lp-speak-feedback">${isTeacherOverride ? '<strong>AI Note:</strong> ' : ''}${escapeHTML(record.aiFeedback)}</div>`
            : ''
        }

        ${
          record.aiSuggestion
            ? `<div class="lp-speak-suggestion"><strong>Suggested Sentence:</strong> ${escapeHTML(record.aiSuggestion)}</div>`
            : ''
        }

        ${
          refSample
            ? `<div class="lp-speak-ref"><strong>Sample Sentence:</strong> ${escapeHTML(refSample)}</div>`
            : ''
        }

        ${
          explanation
            ? `<div class="lp-speak-tip-inline"><strong>Tip:</strong> ${escapeHTML(explanation)}</div>`
            : ''
        }
      </div>
    `;
  }

  function renderSpeakMakeSentenceGroupsHtml(groups, lesson) {
    if (!Array.isArray(groups) || !groups.length) return '';
    const hasPronRows = activePronunciationSentences && activePronunciationSentences.length > 0;
    let globalIdx = 0;

    return `
      <div class="lp-wg-stack lp-speak-stack"${hasPronRows ? ' style="margin-top:28px;"' : ''}>
        ${groups
          .map((grp, gIdx) => {
            const doneCount = grp.items.reduce((acc, ex, i) => {
              const { activeRec } = resolveSpeakSentenceRecord(ex, globalIdx + i);
              return acc + (activeRec ? 1 : 0);
            }, 0);
            const partPrefix = groups.length > 1 ? `Part ${gIdx + 1} • ` : '';
            const kicker = `${partPrefix}Make Sentences`;

            const cardsHtml = grp.items
              .map((ex, i) => {
                const flatIdx = globalIdx + i;
                const { exSource, stableId, subKey, activeRec } = resolveSpeakSentenceRecord(ex, flatIdx);
                const parsedWords = parseSpeakingTargetWordsClient(ex.question || '');
                const sampleSentence = String(ex.answer || ex.correctAnswer || '').trim();
                const tip = String(ex.explanation || '').trim();
                const draft = speakingRecordedDraftByKey[subKey] || null;
                const wordDisplayHtml = parsedWords.length
                  ? parsedWords.map((w) => `<span class="lp-speak-word-chip">${escapeHTML(w)}</span>`).join('<span class="lp-speak-word-sep" aria-hidden="true">·</span>')
                  : '<span class="lp-speak-word-chip">(No target word set)</span>';

                return `
                  <article class="quiz-card-item lp-speak-card" data-speak-card data-speak-gidx="${gIdx}" data-speak-iidx="${i}" data-speak-fidx="${flatIdx}" data-speak-source="${escapeHTML(exSource)}" data-speak-id="${escapeHTML(stableId)}" data-speak-key="${escapeHTML(subKey)}" data-speak-max-pts="${escapeHTML(String(Number(ex.maxPoints) > 0 ? Number(ex.maxPoints) : 100))}">
                    <div class="lp-speak-card-head">
                      <span class="lp-wg-item-index">Question ${i + 1}</span>
                      ${ex.isExtra ? '<span class="lp-wg-extra-tag">Teacher Extra</span>' : ''}
                    </div>

                    <div class="lp-speak-words-wrap">
                      <div class="lp-speak-words-label">${parsedWords.length > 1 ? 'Use these words in your spoken sentence:' : 'Use this word in your spoken sentence:'}</div>
                      <div class="lp-speak-words">${wordDisplayHtml}</div>
                    </div>

                    ${tip ? `<div class="lp-speak-tip"><strong>Tip:</strong> ${escapeHTML(tip)}</div>` : ''}

                    <div class="lp-speak-recorder">
                      <div class="lp-speak-recorder-controls">
                        <button type="button" class="btn btn-primary lp-speak-rec-btn" data-speak-record-btn>
                          <span data-speak-rec-label>${draft ? 'Re-record' : activeRec ? 'Record New' : 'Record'}</span>
                        </button>
                        <button type="button" class="btn btn-secondary" data-speak-stop-btn hidden>Stop</button>
                        <span class="lp-speak-timer" data-speak-timer hidden>00:00</span>
                        <button type="button" class="btn btn-ghost" data-speak-delete-btn ${draft ? '' : 'hidden'}>Delete</button>
                        <button type="button" class="btn btn-primary" data-speak-submit-btn ${draft ? '' : 'disabled'}>${activeRec ? 'Submit New Check' : 'Submit &amp; Check'}</button>
                      </div>

                      <div class="lp-speak-preview" data-speak-preview ${draft ? '' : 'hidden'}>
                        <span class="lp-speak-preview-label">Preview Recording${draft && draft.durationSec ? ` (${formatSpeakTimer(draft.durationSec)})` : ''}</span>
                        <audio controls preload="metadata" data-speak-preview-audio src="${draft ? escapeHTML(draft.objectUrl) : ''}" style="width:100%; height:36px;"></audio>
                      </div>

                      <span class="lp-speak-status" data-speak-status></span>
                    </div>

                    <div data-speak-result>${buildSpeakSentenceResultCardHTML(activeRec, sampleSentence, tip)}</div>
                  </article>
                `;
              })
              .join('');

            globalIdx += grp.items.length;

            return `
              <section class="lp-wg-section" data-speak-group-idx="${gIdx}">
                <div class="lp-wg-section-head">
                  <div class="lp-wg-section-head-main">
                    <div class="lp-wg-section-kicker">${escapeHTML(kicker)}</div>
                    <h3 class="lp-wg-section-title">${escapeHTML(grp.groupTitle)}</h3>
                    <p class="lp-wg-section-desc">Press Record, speak a complete sentence using the word(s) shown, then stop and submit for AI grading. Your teacher can also listen to your recording and review or override the grade.</p>
                  </div>
                  <span class="lp-wg-progress-counter" data-speak-group-progress>${doneCount} / ${grp.items.length} Checked</span>
                </div>
                <div class="quiz-questions-stack" style="display:flex; flex-direction:column; gap:16px;">
                  ${cardsHtml}
                </div>
              </section>
            `;
          })
          .join('')}
      </div>
    `;
  }

  function bindSpeakMakeSentenceGroups(container, lesson, groups) {
    if (!container || !Array.isArray(groups) || !groups.length) return;
    const isChineseLesson = getLessonSubject(lesson) === 'chinese';
    const targetLanguage = isChineseLesson ? 'chinese' : 'english';

    const updateGroupProgress = (gIdx) => {
      const grp = groups[gIdx];
      const section = container.querySelector(`[data-speak-group-idx="${gIdx}"]`);
      const pill = section ? section.querySelector('[data-speak-group-progress]') : null;
      if (!grp || !pill) return;
      const done = grp.items.reduce((acc, ex, i) => {
        const card = section.querySelector(`[data-speak-iidx="${i}"]`);
        const k = card ? card.getAttribute('data-speak-key') : '';
        return acc + (k && (localSpeakingStateByKey[k] || myExerciseSubmissionsByKey[k]) ? 1 : 0);
      }, 0);
      pill.textContent = `${done} / ${grp.items.length} Checked`;
    };

    container.querySelectorAll('[data-speak-card]').forEach((card) => {
      const gIdx = Number(card.getAttribute('data-speak-gidx'));
      const iIdx = Number(card.getAttribute('data-speak-iidx'));
      const item = groups[gIdx] && groups[gIdx].items[iIdx];
      if (!item) return;

      const subKey = card.getAttribute('data-speak-key') || '';
      const exSource = card.getAttribute('data-speak-source') || 'standard';
      const stableId = card.getAttribute('data-speak-id') || '';
      const maxPoints = Number(card.getAttribute('data-speak-max-pts')) || 100;

      const recBtn = card.querySelector('[data-speak-record-btn]');
      const recLabel = card.querySelector('[data-speak-rec-label]');
      const stopBtn = card.querySelector('[data-speak-stop-btn]');
      const timerEl = card.querySelector('[data-speak-timer]');
      const delBtn = card.querySelector('[data-speak-delete-btn]');
      const submitBtn = card.querySelector('[data-speak-submit-btn]');
      const previewWrap = card.querySelector('[data-speak-preview]');
      const previewLabel = card.querySelector('.lp-speak-preview-label');
      const previewAudio = card.querySelector('[data-speak-preview-audio]');
      const statusEl = card.querySelector('[data-speak-status]');
      const resultSlot = card.querySelector('[data-speak-result]');

      const clearDraft = () => {
        const prev = speakingRecordedDraftByKey[subKey];
        if (prev && prev.objectUrl) {
          try { URL.revokeObjectURL(prev.objectUrl); } catch (_) {}
        }
        delete speakingRecordedDraftByKey[subKey];
        if (previewWrap) previewWrap.hidden = true;
        if (previewAudio) previewAudio.removeAttribute('src');
        if (delBtn) delBtn.hidden = true;
        if (submitBtn) submitBtn.disabled = true;
        if (recLabel) recLabel.textContent = localSpeakingStateByKey[subKey] || myExerciseSubmissionsByKey[subKey] ? 'Record New' : 'Record';
      };

      const resetCardRecUi = () => {
        if (recBtn) {
          recBtn.disabled = false;
          recBtn.classList.remove('is-recording');
        }
        if (stopBtn) stopBtn.hidden = true;
        if (timerEl) timerEl.hidden = true;
      };

      if (recBtn) {
        recBtn.onclick = async () => {
          if (activeSpeakingRecorder) {
            stopActiveSpeakSentenceRecorder({ cancel: true });
          }
          if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') {
            if (statusEl) statusEl.textContent = 'Audio recording is not supported in this browser.';
            return;
          }
          let stream;
          try {
            stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          } catch (_) {
            if (statusEl) statusEl.textContent = 'Microphone permission denied. Please allow microphone access to record.';
            return;
          }

          let preferredMime = '';
          const mimeCandidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
          for (const m of mimeCandidates) {
            if (typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(m)) {
              preferredMime = m;
              break;
            }
          }

          let mediaRecorder;
          try {
            mediaRecorder = preferredMime ? new MediaRecorder(stream, { mimeType: preferredMime }) : new MediaRecorder(stream);
          } catch (_) {
            stream.getTracks().forEach((t) => t.stop());
            if (statusEl) statusEl.textContent = 'Could not start audio recorder on this device.';
            return;
          }

          const state = {
            mediaRecorder,
            stream,
            timerId: null,
            subKey,
            startedAt: Date.now(),
            chunks: [],
            cancelled: false,
            onStopUi: () => resetCardRecUi()
          };
          activeSpeakingRecorder = state;

          if (statusEl) statusEl.textContent = 'Recording… speak your sentence clearly.';
          if (recBtn) {
            recBtn.disabled = true;
            recBtn.classList.add('is-recording');
          }
          if (recLabel) recLabel.textContent = 'Recording';
          if (stopBtn) stopBtn.hidden = false;
          if (timerEl) {
            timerEl.hidden = false;
            timerEl.textContent = '00:00';
          }
          if (submitBtn) submitBtn.disabled = true;

          state.timerId = setInterval(() => {
            const elapsed = Math.floor((Date.now() - state.startedAt) / 1000);
            if (timerEl) timerEl.textContent = formatSpeakTimer(elapsed);
            if (elapsed >= 90) {
              stopActiveSpeakSentenceRecorder({ cancel: false });
            }
          }, 500);

          mediaRecorder.ondataavailable = (evt) => {
            if (evt.data && evt.data.size > 0) {
              state.chunks.push(evt.data);
            }
          };

          mediaRecorder.onstop = () => {
            if (state.timerId) {
              clearInterval(state.timerId);
              state.timerId = null;
            }
            try { state.stream.getTracks().forEach((t) => t.stop()); } catch (_) {}
            if (activeSpeakingRecorder === state) activeSpeakingRecorder = null;
            resetCardRecUi();
            if (state.cancelled) {
              if (recLabel) recLabel.textContent = speakingRecordedDraftByKey[subKey] ? 'Re-record' : 'Record';
              return;
            }
            const rawMime = String(mediaRecorder.mimeType || preferredMime || 'audio/webm').split(';')[0].trim().toLowerCase() || 'audio/webm';
            const blob = new Blob(state.chunks, { type: rawMime });
            if (!blob.size) {
              if (statusEl) statusEl.textContent = 'Recording was empty. Please try again.';
              if (recLabel) recLabel.textContent = 'Record';
              return;
            }
            if (blob.size > 10 * 1024 * 1024) {
              if (statusEl) statusEl.textContent = 'Recording is too large (max 10 MB). Please record a shorter sentence.';
              if (recLabel) recLabel.textContent = 'Re-record';
              return;
            }
            const prev = speakingRecordedDraftByKey[subKey];
            if (prev && prev.objectUrl) {
              try { URL.revokeObjectURL(prev.objectUrl); } catch (_) {}
            }
            const objectUrl = URL.createObjectURL(blob);
            const durationSec = Math.max(1, Math.round((Date.now() - state.startedAt) / 1000));
            speakingRecordedDraftByKey[subKey] = { blob, objectUrl, mimeType: rawMime, durationSec };

            if (previewWrap) previewWrap.hidden = false;
            if (previewLabel) previewLabel.textContent = `Preview Recording (${formatSpeakTimer(durationSec)})`;
            if (previewAudio) previewAudio.src = objectUrl;
            if (delBtn) delBtn.hidden = false;
            if (submitBtn) submitBtn.disabled = false;
            if (recLabel) recLabel.textContent = 'Re-record';
            if (statusEl) statusEl.textContent = 'Recording ready. Preview it or click Submit & Check.';
            if (deferredPronunciationRefreshPending && activeLesson && !activeSpeakingRecorder) {
              deferredPronunciationRefreshPending = false;
              renderPronunciationSection(activeLesson);
            }
          };

          mediaRecorder.start(250);
        };
      }

      if (stopBtn) {
        stopBtn.onclick = () => {
          stopActiveSpeakSentenceRecorder({ cancel: false });
        };
      }

      if (delBtn) {
        delBtn.onclick = () => {
          if (activeSpeakingRecorder && activeSpeakingRecorder.subKey === subKey) {
            stopActiveSpeakSentenceRecorder({ cancel: true });
          }
          clearDraft();
          if (statusEl) statusEl.textContent = 'Recording removed.';
        };
      }

      if (submitBtn) {
        submitBtn.onclick = async () => {
          const draft = speakingRecordedDraftByKey[subKey];
          if (!draft || !draft.blob) {
            if (statusEl) statusEl.textContent = 'Please record your sentence first.';
            return;
          }
          const parsedWords = parseSpeakingTargetWordsClient(item.question || '');
          const sampleSentence = String(item.answer || item.correctAnswer || '').trim();
          const tip = String(item.explanation || '').trim();

          submitBtn.disabled = true;
          if (recBtn) recBtn.disabled = true;
          if (delBtn) delBtn.disabled = true;
          const prevLabel = submitBtn.textContent;
          submitBtn.textContent = 'Grading…';
          if (statusEl) statusEl.textContent = 'Uploading recording and evaluating with AI…';

          let audioBase64 = '';
          try {
            audioBase64 = await blobToBase64Audio(draft.blob);
          } catch (_) {
            submitBtn.disabled = false;
            if (recBtn) recBtn.disabled = false;
            if (delBtn) delBtn.disabled = false;
            submitBtn.textContent = prevLabel;
            if (statusEl) statusEl.textContent = 'Could not prepare audio for upload.';
            return;
          }

          const resp = await callGradeSpeakingApi({
            lessonId: lesson.id,
            lessonTitle: lesson.title || '',
            exerciseId: stableId,
            exerciseSource: exSource,
            targetWords: parsedWords,
            sampleSentence,
            tip,
            targetLanguage,
            audioBase64,
            audioMimeType: draft.mimeType,
            maxPoints
          });

          if (recBtn) recBtn.disabled = false;
          if (delBtn) delBtn.disabled = false;

          if (!resp || !resp.success) {
            submitBtn.disabled = false;
            submitBtn.textContent = prevLabel;
            if (statusEl) statusEl.textContent = (resp && resp.error) || 'Could not grade recording right now. Please try again.';
            return;
          }

          const grading = resp.grading || {};
          const mergedRecord = resp.submission
            ? {
                ...resp.submission,
                transcript: resp.submission.studentAnswer || grading.transcript || '',
                usedWords: Array.isArray(resp.submission.usedWords) ? resp.submission.usedWords : grading.usedWords || [],
                missingWords: Array.isArray(resp.submission.missingWords) ? resp.submission.missingWords : grading.missingWords || [],
                studentAudioUrl: resp.submission.studentAudioUrl || resp.studentAudioUrl || '',
                warning: resp.warning || ''
              }
            : {
                studentAnswer: grading.transcript || '',
                transcript: grading.transcript || '',
                usedWords: grading.usedWords || [],
                missingWords: grading.missingWords || [],
                studentAudioUrl: resp.studentAudioUrl || '',
                referenceAnswer: sampleSentence,
                verdict: grading.verdict || 'pending',
                scorePct: grading.scorePct ?? null,
                gradingSource: grading.gradingSource || 'ai_graded',
                aiFeedback: grading.aiFeedback || '',
                aiSuggestion: grading.aiSuggestion || '',
                status: resp.aiUnavailable ? 'pending_review' : 'auto_graded',
                warning: resp.warning || '',
                updatedAt: new Date().toISOString()
              };

          localSpeakingStateByKey[subKey] = mergedRecord;
          if (resp.submission) {
            myExerciseSubmissionsByKey[subKey] = resp.submission;
          }
          clearDraft();
          submitBtn.textContent = 'Submit New Check';
          if (statusEl) {
            statusEl.textContent = resp.submission
              ? 'Saved with audio recording (teacher can replay & override).'
              : 'Checked! Sign in to save recordings for teacher review.';
          }
          if (resultSlot) {
            resultSlot.innerHTML = buildSpeakSentenceResultCardHTML(mergedRecord, sampleSentence, tip);
            if (window.LinguaBackend && typeof window.LinguaBackend.hydrateMediaElements === 'function') {
              window.LinguaBackend.hydrateMediaElements(resultSlot);
            }
          }
          updateGroupProgress(gIdx);
          markTabActivitySatisfied(lesson.id, 'speaking');
          refreshWorkspaceTabGatingUI(lesson);
        };
      }
    });

    if (window.LinguaBackend && typeof window.LinguaBackend.hydrateMediaElements === 'function') {
      window.LinguaBackend.hydrateMediaElements(container);
    }
  }

  // --- Main Pronunciation Section Renderer ---
  function renderPronunciationSection(lesson) {
    const panel = document.getElementById('panel-speaking') || document.getElementById('panel-pronunciation');
    if (!panel) return;

    stopActiveSpeakSentenceRecorder({ cancel: true });
    activePronunciationLesson = lesson;
    activePronunciationSentences = getLessonPronunciationSentences(lesson);
    currentPronunciationIndex = 0;

    const sentences = activePronunciationSentences;
    const speakSentenceItems = getLessonSpeakMakeSentenceExercises(lesson);
    const speakGroups = groupSpeakMakeSentenceForDisplay(speakSentenceItems);
    const speakGroupsHtml = speakGroups.length ? renderSpeakMakeSentenceGroupsHtml(speakGroups, lesson) : '';
    const extraSpeakingOpen = getBatchExtraForSkill(lesson, 'speaking').filter(isExtraOpenAnswerItem);
    const speakingOpenHtml = extraSpeakingOpen.length
      ? `<div class="quiz-questions-stack" style="margin-top:20px;">${extraSpeakingOpen.map((it, idx) => buildExtraOpenAnswerCardHTML(it, 'speaking', idx, '')).join('')}</div>`
      : '';
    const hasBonus = getLessonBonusItems(lesson).all.length > 0;
    if (!sentences.length) {
      panel.innerHTML = `
        <div class="pronunciation-workspace">
          ${
            speakGroupsHtml || speakingOpenHtml
              ? `${speakGroupsHtml}${speakingOpenHtml}`
              : `<div class="quiz-card-item" style="text-align:center; padding:48px 24px; background:#f8fafc; border:1px dashed #cbd5e1; border-radius:16px;">
                  <div style="font-size:2.2rem; margin-bottom:10px;" aria-hidden="true">🎤</div>
                  <h3 style="margin:0 0 8px; font-size:1.18rem; font-weight:700; color:#1e293b;">No Speaking Exercises Yet</h3>
                  <p style="margin:0 auto; max-width:460px; color:#64748b; font-size:0.95rem; line-height:1.6;">
                    There are currently no speaking practice sentences added for this lesson.${hasBonus ? ' You can explore Bonus materials or mark this lesson complete below.' : ' You can mark this lesson complete below.'}
                  </p>
                </div>`
          }

          <div class="workspace-complete-bar" style="margin-top:24px;">
            <div>
              <strong>${hasBonus ? 'Ready for Bonus materials?' : 'Finished this lesson?'}</strong>
              <span>${hasBonus ? 'Continue to the Bonus tab or mark this lesson complete.' : 'Mark complete and leave a lesson review for our team.'}</span>
            </div>
            <div style="display:flex; gap:10px; flex-wrap:wrap;">
              ${hasBonus ? `<button type="button" class="btn btn-secondary" id="btnPronGoToBonusEmpty">Continue to Bonus →</button>` : ''}
              <button type="button" class="btn btn-primary" id="btnPronFinishLessonReview">
                ✓ Finish Lesson &amp; Leave Review
              </button>
            </div>
          </div>
        </div>
      `;
      bindSpeakMakeSentenceGroups(panel, lesson, speakGroups);
      bindOpenAnswerCards(panel, lesson);
      panel.querySelectorAll('.quiz-tts-btn').forEach((btn) => {
        btn.onclick = () => {
          const txt = btn.getAttribute('data-speak-text');
          if (txt) speakChinese(txt);
        };
      });
      const goBonusEmpty = document.getElementById('btnPronGoToBonusEmpty');
      if (goBonusEmpty) {
        goBonusEmpty.onclick = () => handleWorkspaceNextTabClick('speaking', 'bonus');
      }
      const finishLessonBtnEmpty = document.getElementById('btnPronFinishLessonReview');
      if (finishLessonBtnEmpty) {
        finishLessonBtnEmpty.onclick = () => {
          completeCurriculumLesson(lesson, { score: 100 });
        };
      }
      refreshWorkspaceTabGatingUI(lesson);
      return;
    }

    const currentSentence = sentences[0];

    const dotsHtml = sentences.map((_, idx) => `
      <button type="button" class="pron-dot-btn ${idx === 0 ? 'active' : ''}" data-idx="${idx}" title="Sentence ${idx + 1}" aria-label="Sentence ${idx + 1}">
        ${idx + 1}
      </button>
    `).join('');

    panel.innerHTML = `
      <div class="pronunciation-workspace">
        <!-- Top Status Bar with Badges and Carousel Navigation -->
        <div class="pron-top-bar">
          <div class="pron-badges-wrap">
            <span class="pron-badge-topic" id="pronBadgeTopic">
              ${escapeHTML(currentSentence.focus || lesson.title)}
            </span>
            <span class="pron-badge-step" id="pronBadgeStep">
              Sentence 1 of ${sentences.length}
            </span>
          </div>

          <div class="pron-nav-pills" id="pronNavPills" role="tablist" aria-label="Sentence Carousel">
            ${dotsHtml}
          </div>
        </div>

        <!-- Target Sentence Showcase Card -->
        <div class="pron-target-card">
          <div class="pron-target-pinyin" id="pronTargetPinyin">
            ${escapeHTML(currentSentence.pinyin)}
          </div>
          <div class="pron-target-chinese chinese-kaiti" id="pronTargetChinese" style="font-family: 'KaiTi', 'STKaiti', '楷体', 'Kaiti SC', 'Ma Shan Zheng', serif;">
            ${escapeHTML(currentSentence.chinese)}
          </div>
          <div class="pron-target-meaning" id="pronTargetMeaning">
            "${escapeHTML(currentSentence.meaning)}"
          </div>

          <!-- Audio Reference Player -->
          <div class="pron-audio-controls" id="pronAudioControls" ${(String(currentSentence.audioUrl || '').trim() || String(currentSentence.chinese || '').trim()) ? '' : 'hidden'}>
            <button type="button" class="btn-pron-audio" id="btnPronListenNormal">
              <span>🔊 Listen Native (1.0x)</span>
            </button>
            <button type="button" class="btn-pron-audio" id="btnPronListenSlow">
              <span>🐢 Slow Speed (0.6x)</span>
            </button>
          </div>
        </div>

        <!-- Microphone Interactive Console -->
        <div class="pron-mic-console" id="pronMicConsole">
          <div class="pron-mic-btn-wrap">
            <div class="pron-mic-pulse-ring"></div>
            <button type="button" class="pron-mic-btn" id="btnPronRecord" title="Click to Read Aloud" aria-label="Start recording pronunciation">
              🎙️
            </button>
          </div>

          <div class="pron-mic-status-text" id="pronMicStatusText">
            🎙️ Click to Read Aloud
          </div>

          <p class="pron-mic-hint">
            Press the mic, read at your own pace, and click the mic again when finished to check your score.
          </p>

          <!-- Sound Wave Animation Bars -->
          <div class="pron-sound-wave-bars" id="pronSoundWaveBars">
            <div class="pron-wave-bar"></div>
            <div class="pron-wave-bar"></div>
            <div class="pron-wave-bar"></div>
            <div class="pron-wave-bar"></div>
            <div class="pron-wave-bar"></div>
          </div>

          <!-- Live Interim Transcript Preview -->
          <div class="pron-interim-box" id="pronInterimBox">
            <span id="pronInterimText">Listening... Speak in Mandarin now</span>
          </div>
        </div>

        <!-- Visual Word-by-Word Feedback Card -->
        <div class="pron-feedback-container" id="pronFeedbackContainer"></div>

        <!-- Manual Evaluation Fallback for Browsers / Environments -->
        <div class="pron-manual-test-wrap">
          <span>💡 Or test feedback by typing what was said:</span>
          <form class="pron-manual-form" id="pronManualForm">
            <input type="text" class="pron-manual-input" id="pronManualInput" placeholder="e.g. 早上好天气好" value="" />
            <button type="submit" class="btn-pron-evaluate">Evaluate</button>
          </form>
        </div>

        ${speakGroupsHtml}

        ${speakingOpenHtml}

        <div class="workspace-complete-bar">
          <div>
            <strong>${hasBonus ? 'Explore Bonus materials or finish up' : 'Finished this lesson?'}</strong>
            <span>${hasBonus ? 'Check extra videos, images, downloadable docs, and notes in Bonus.' : 'Mark complete and leave a lesson review for our team.'}</span>
          </div>
          <div style="display:flex; gap:10px; flex-wrap:wrap;">
            ${hasBonus ? `<button type="button" class="btn btn-secondary" id="btnPronGoToBonus">Continue to Bonus →</button>` : ''}
            <button type="button" class="btn btn-primary" id="btnPronFinishLessonReview">
              ✓ Finish Lesson &amp; Leave Review
            </button>
          </div>
        </div>
      </div>
    `;

    bindSpeakMakeSentenceGroups(panel, lesson, speakGroups);
    bindOpenAnswerCards(panel, lesson);
    panel.querySelectorAll('.quiz-tts-btn').forEach((btn) => {
      btn.onclick = () => {
        const txt = btn.getAttribute('data-speak-text');
        if (txt) speakChinese(txt);
      };
    });

    // Hook Carousel Dots
    panel.querySelectorAll('.pron-dot-btn').forEach(btn => {
      btn.onclick = () => {
        const idx = parseInt(btn.dataset.idx, 10);
        switchPronunciationSentence(idx);
      };
    });

    // Hook Audio Buttons (static natural Xiaoxiao -8% MP3 at 1.0x / 0.6x speed, with speech fallback)
    const btnNormal = document.getElementById('btnPronListenNormal');
    if (btnNormal) {
      btnNormal.onclick = () => {
        const sentence = activePronunciationSentences[currentPronunciationIndex];
        if (!sentence) return;
        playUploadedAudioUrl(sentence.audioUrl || '', 1.0, null, sentence.chinese || '');
      };
    }

    const btnSlow = document.getElementById('btnPronListenSlow');
    if (btnSlow) {
      btnSlow.onclick = () => {
        const sentence = activePronunciationSentences[currentPronunciationIndex];
        if (!sentence) return;
        playUploadedAudioUrl(sentence.audioUrl || '', 0.6, null, sentence.chinese || '');
      };
    }

    // Hook Mic Button
    const btnRecord = document.getElementById('btnPronRecord');
    if (btnRecord) {
      btnRecord.onclick = () => {
        const sentence = activePronunciationSentences[currentPronunciationIndex];
        togglePronunciationRecording(sentence);
      };
    }

    // Hook Manual Form
    const manualForm = document.getElementById('pronManualForm');
    if (manualForm) {
      manualForm.onsubmit = (e) => {
        e.preventDefault();
        const input = document.getElementById('pronManualInput');
        if (input && input.value.trim()) {
          const sentence = activePronunciationSentences[currentPronunciationIndex];
          evaluateAndRenderPronunciation(input.value.trim(), sentence);
        }
      };
    }

    const goBonusBtn = document.getElementById('btnPronGoToBonus');
    if (goBonusBtn) {
      goBonusBtn.onclick = () => handleWorkspaceNextTabClick('speaking', 'bonus');
    }

    // Hook Finish Lesson & Review CTA
    const finishLessonBtn = document.getElementById('btnPronFinishLessonReview');
    if (finishLessonBtn) {
      finishLessonBtn.onclick = () => {
        completeCurriculumLesson(lesson, { score: 100 });
      };
    }
    refreshWorkspaceTabGatingUI(lesson);
  }

  // --- SECTION 6: BONUS WORKSPACE (GROUPED VIEW-ONLY VIDEOS & IMAGES + PDF/DOCS/ZIP DOWNLOADS + NOTES) ---
  let bonusLightboxImages = [];
  let bonusLightboxIndex = 0;
  let bonusLightboxKeyBound = false;

  function closeBonusImageLightbox() {
    const backdrop = document.getElementById('bonusImageLightbox');
    if (!backdrop) return;
    backdrop.classList.remove('is-open');
    backdrop.setAttribute('aria-hidden', 'true');
  }

  function renderBonusImageLightboxSlide() {
    const backdrop = document.getElementById('bonusImageLightbox');
    const dialog = document.getElementById('bonusImageLightboxDialog');
    if (!backdrop || !dialog || !bonusLightboxImages.length) return;

    const total = bonusLightboxImages.length;
    const idx = ((bonusLightboxIndex % total) + total) % total;
    bonusLightboxIndex = idx;
    const item = bonusLightboxImages[idx];
    const resolvedSrc = backendAssetUrl(item.url);

    dialog.innerHTML = `
      <div class="bonus-lightbox-top">
        <div>
          <h3 class="bonus-lightbox-title">${escapeHTML(item.title || `Image ${idx + 1}`)}</h3>
          <div class="bonus-lightbox-counter">${idx + 1} / ${total} · View only</div>
        </div>
        <button type="button" class="bonus-lightbox-close" id="btnCloseBonusLightbox" aria-label="Close image viewer">✕</button>
      </div>
      <div class="bonus-lightbox-stage" id="bonusLightboxStage">
        ${total > 1 ? `<button type="button" class="bonus-lightbox-nav prev" id="btnBonusLightboxPrev" aria-label="Previous image">‹</button>` : ''}
        <img
          src="${escapeHTML(resolvedSrc)}"
          data-media-src="${escapeHTML(item.url)}"
          alt="${escapeHTML(item.title || 'Bonus lesson image')}"
          class="bonus-lightbox-img"
          draggable="false"
        />
        ${total > 1 ? `<button type="button" class="bonus-lightbox-nav next" id="btnBonusLightboxNext" aria-label="Next image">›</button>` : ''}
      </div>
      ${item.description ? `<div class="bonus-lightbox-caption">${wrapChineseInKaiti(escapeHTML(item.description))}</div>` : ''}
    `;

    const imgEl = dialog.querySelector('img');
    if (imgEl && window.LinguaBackend && typeof window.LinguaBackend.attachMediaFallback === 'function') {
      window.LinguaBackend.attachMediaFallback(imgEl, item.url, 'image');
    }
    if (window.LinguaBackend && typeof window.LinguaBackend.hydrateMediaElements === 'function') {
      window.LinguaBackend.hydrateMediaElements(dialog);
    }

    const stage = document.getElementById('bonusLightboxStage');
    if (stage) {
      stage.oncontextmenu = (ev) => {
        ev.preventDefault();
        return false;
      };
    }

    const closeBtn = document.getElementById('btnCloseBonusLightbox');
    if (closeBtn) closeBtn.onclick = () => closeBonusImageLightbox();

    const prevBtn = document.getElementById('btnBonusLightboxPrev');
    if (prevBtn) {
      prevBtn.onclick = (ev) => {
        ev.stopPropagation();
        bonusLightboxIndex -= 1;
        renderBonusImageLightboxSlide();
      };
    }

    const nextBtn = document.getElementById('btnBonusLightboxNext');
    if (nextBtn) {
      nextBtn.onclick = (ev) => {
        ev.stopPropagation();
        bonusLightboxIndex += 1;
        renderBonusImageLightboxSlide();
      };
    }
  }

  function openBonusImageLightbox(images, startIndex) {
    const backdrop = document.getElementById('bonusImageLightbox');
    if (!backdrop || !Array.isArray(images) || !images.length) return;
    bonusLightboxImages = images;
    bonusLightboxIndex = Number(startIndex) || 0;
    backdrop.classList.add('is-open');
    backdrop.setAttribute('aria-hidden', 'false');
    renderBonusImageLightboxSlide();

    backdrop.onclick = (ev) => {
      if (ev.target === backdrop) closeBonusImageLightbox();
    };

    if (!bonusLightboxKeyBound) {
      bonusLightboxKeyBound = true;
      document.addEventListener('keydown', (ev) => {
        const lb = document.getElementById('bonusImageLightbox');
        if (!lb || !lb.classList.contains('is-open')) return;
        if (ev.key === 'Escape') {
          closeBonusImageLightbox();
        } else if (ev.key === 'ArrowLeft' && bonusLightboxImages.length > 1) {
          bonusLightboxIndex -= 1;
          renderBonusImageLightboxSlide();
        } else if (ev.key === 'ArrowRight' && bonusLightboxImages.length > 1) {
          bonusLightboxIndex += 1;
          renderBonusImageLightboxSlide();
        }
      });
    }
  }

  async function downloadBonusDocumentFile(item, btnEl) {
    if (!item || !item.url || !isAllowedBonusDownloadFile(item)) {
      if (window.LinguaAuthUI && typeof window.LinguaAuthUI.showToast === 'function') {
        window.LinguaAuthUI.showToast('Only PDF, Docs, and ZIP files can be downloaded.', 'error');
      }
      return false;
    }

    const rawUrl = String(item.url || '').trim();
    const cleanFileName = (() => {
      const explicit = String(item.filename || '').trim();
      if (explicit && BONUS_DOWNLOADABLE_EXT_RE.test(explicit)) return explicit;
      const fromUrl = decodeURIComponent(rawUrl.split('#')[0].split('?')[0].split('/').pop() || '');
      if (fromUrl && BONUS_DOWNLOADABLE_EXT_RE.test(fromUrl)) return fromUrl;
      const ext = getBonusFileExtensionLabel(item).toLowerCase();
      const baseSlug = String(item.title || 'bonus-file')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'bonus-file';
      return `${baseSlug}.${ext}`;
    })();

    const origText = btnEl ? btnEl.textContent : '';
    if (btnEl) {
      btnEl.disabled = true;
      btnEl.textContent = 'Downloading…';
    }

    try {
      if (/^data:/i.test(rawUrl)) {
        triggerPdfAnchorDownload(rawUrl, cleanFileName, false);
        if (window.LinguaAuthUI && typeof window.LinguaAuthUI.showToast === 'function') {
          window.LinguaAuthUI.showToast(`Download started (${cleanFileName}).`, 'success');
        }
        return true;
      }

      const candidates = getLessonPdfCandidateUrls(rawUrl);
      for (let i = 0; i < candidates.length; i++) {
        try {
          const res = await fetch(candidates[i], { cache: 'no-store' });
          if (!res.ok) continue;
          const ct = String(res.headers.get('content-type') || '').toLowerCase();
          if (ct.includes('text/html')) continue;
          const blob = await res.blob();
          if (!blob || blob.size === 0) continue;
          const objectUrl = URL.createObjectURL(blob);
          triggerPdfAnchorDownload(objectUrl, cleanFileName, false);
          setTimeout(() => {
            try { URL.revokeObjectURL(objectUrl); } catch (_) {}
          }, 60000);
          if (window.LinguaAuthUI && typeof window.LinguaAuthUI.showToast === 'function') {
            window.LinguaAuthUI.showToast(`Download started (${cleanFileName}).`, 'success');
          }
          return true;
        } catch (_) {}
      }

      if (candidates.length > 0) {
        triggerPdfAnchorDownload(candidates[0], cleanFileName, true);
        if (window.LinguaAuthUI && typeof window.LinguaAuthUI.showToast === 'function') {
          window.LinguaAuthUI.showToast(`Opened ${cleanFileName} for download.`, 'success');
        }
        return true;
      }

      if (window.LinguaAuthUI && typeof window.LinguaAuthUI.showToast === 'function') {
        window.LinguaAuthUI.showToast('Could not download this file right now.', 'error');
      }
      return false;
    } finally {
      if (btnEl) {
        btnEl.disabled = false;
        btnEl.textContent = origText;
      }
    }
  }

  function renderBonusSection(lesson, opts) {
    const panel = document.getElementById('panel-bonus');
    if (!panel || !lesson) return;
    const force = Boolean(opts && opts.force);
    const lessonKey = String(lesson.id || '');
    if (!force && panel.dataset.renderedLessonId === lessonKey && panel.innerHTML) {
      return;
    }

    disconnectBonusVideoObserver();
    const bonusData = getLessonBonusItems(lesson);
    if (!bonusData.all.length) {
      panel.innerHTML = '';
      delete panel.dataset.renderedLessonId;
      return;
    }

    const rawLessonPoster = String(lesson.posterUrl || lesson.poster_url || lesson.poster || '').trim();
    const defaultBonusPosterUrl = backendAssetUrl(rawLessonPoster || 'assets/images/hsk02-ppt-01-cover-mx3ni0xj-lo14.jpg');
    const buildBonusPosterSvg = (titleText) =>
      `data:image/svg+xml;utf8,${encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450" width="100%" height="100%"><defs><linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#1e293b"/><stop offset="100%" stop-color="#431407"/></linearGradient></defs><rect width="800" height="450" fill="url(#bg)"/><text x="400" y="215" font-family="'Noto Serif SC', serif" font-weight="700" font-size="38" fill="#fed7aa" text-anchor="middle">${escapeHTML(titleText || lesson.chineseTitle || lesson.title || 'Bonus Video')}</text><text x="400" y="262" font-family="system-ui, sans-serif" font-size="18" fill="#fdba74" text-anchor="middle">${escapeHTML(lesson.title || 'Click Play to Watch')}</text></svg>`
      )}`;

    const sectionsHtml = [];

    if (bonusData.videos.length > 0) {
      sectionsHtml.push(`
        <section class="bonus-section-group" aria-label="Bonus Videos">
          <div class="bonus-section-header">
            <h3 class="bonus-section-heading">Bonus Videos</h3>
            <span class="bonus-section-meta">${bonusData.videos.length} ${bonusData.videos.length === 1 ? 'video' : 'videos'} · View only</span>
          </div>
          <div class="bonus-videos-grid">
            ${bonusData.videos
              .map((v, idx) => {
                const vSource = parseLessonVideoSource(v.url);
                const isEmbed = Boolean(vSource.isEmbed && vSource.embedUrl);
                const rawItemPoster = String(v.poster || v.posterUrl || v.poster_url || '').trim() || rawLessonPoster;
                const itemPoster = rawItemPoster
                  ? backendAssetUrl(rawItemPoster)
                  : vSource.thumbnailUrl || defaultBonusPosterUrl;
                const videoTitle = v.title || `Bonus Video ${idx + 1}`;
                const resolvedVideoUrl = !isEmbed && vSource.isExternal && vSource.streamUrl
                  ? vSource.streamUrl
                  : backendAssetUrl(v.url);
                const stagePlayerHtml = isEmbed
                  ? `<iframe
                      class="bonus-video-embed"
                      data-bonus-embed-idx="${idx}"
                      data-bonus-raw-poster="${escapeHTML(rawItemPoster)}"
                      data-embed-src="${escapeHTML(vSource.embedUrl)}"
                      data-autoplay-embed-src="${escapeHTML(vSource.autoplayEmbedUrl || vSource.embedUrl)}"
                      data-fs-title="${escapeHTML(videoTitle)}"
                      title="${escapeHTML(videoTitle)}"
                      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen"
                      allowfullscreen
                      referrerpolicy="strict-origin-when-cross-origin"
                    ></iframe>`
                  : `<video
                      class="bonus-video-player"
                      data-bonus-video-idx="${idx}"
                      data-bonus-raw-poster="${escapeHTML(rawItemPoster)}"
                      data-media-src="${escapeHTML(vSource.isExternal && vSource.streamUrl ? vSource.streamUrl : v.url)}"
                      data-fs-title="${escapeHTML(videoTitle)}"
                      data-deferred-src="${escapeHTML(resolvedVideoUrl)}"
                      poster="${escapeHTML(itemPoster)}"
                      controls
                      controlsList="nodownload noplaybackrate"
                      disablePictureInPicture
                      playsinline
                      preload="none"
                    ></video>
                    <div class="lp-video-loading-overlay" aria-hidden="true">
                      <div class="lp-video-spinner" role="progressbar" aria-label="Loading bonus video"></div>
                      <span class="lp-video-loading-pill">Loading video…</span>
                    </div>`;
                return `
              <article class="bonus-video-card" data-bonus-protected="1">
                <div class="bonus-video-stage" data-bonus-protected="1">
                  ${stagePlayerHtml}
                  <div class="story-video-cover bonus-video-cover" role="button" tabindex="0" aria-label="Play ${escapeHTML(videoTitle)}">
                    <img class="story-video-cover-img" src="${escapeHTML(itemPoster)}" alt="${escapeHTML(videoTitle)}" referrerpolicy="no-referrer" loading="lazy">
                    <div class="story-video-cover-scrim" aria-hidden="true"></div>
                    <div class="story-video-cover-play">
                      <span class="story-video-cover-play-btn" aria-hidden="true">▶</span>
                      <span class="story-video-cover-label">${escapeHTML(videoTitle)}</span>
                    </div>
                  </div>
                </div>
                <div class="bonus-video-actions">
                  <span class="bonus-video-view-label">View only</span>
                  <button
                    type="button"
                    class="bonus-video-fs-btn"
                    data-lp-video-fs
                    data-lp-video-protected="1"
                    data-lp-video-title="${escapeHTML(videoTitle)}"
                    aria-label="View ${escapeHTML(videoTitle)} Fullscreen"
                  >⛶ Fullscreen</button>
                </div>
                ${
                  v.title || v.description
                    ? `<div class="bonus-media-body">
                        ${v.title ? `<h4 class="bonus-item-title">${wrapChineseInKaiti(escapeHTML(v.title))}</h4>` : ''}
                        ${v.description ? `<p class="bonus-item-desc">${wrapChineseInKaiti(escapeHTML(v.description))}</p>` : ''}
                      </div>`
                    : ''
                }
              </article>
            `;
              })
              .join('')}
          </div>
        </section>
      `);
    }

    if (bonusData.images.length > 0) {
      sectionsHtml.push(`
        <section class="bonus-section-group" aria-label="Bonus Images">
          <div class="bonus-section-header">
            <h3 class="bonus-section-heading">Images &amp; Visual Notes</h3>
            <span class="bonus-section-meta">${bonusData.images.length} ${bonusData.images.length === 1 ? 'image' : 'images'} · View only</span>
          </div>
          <div class="bonus-images-grid">
            ${bonusData.images
              .map(
                (img, idx) => `
              <article class="bonus-image-card" data-bonus-protected="1">
                <button
                  type="button"
                  class="bonus-image-trigger"
                  data-bonus-img-open="${idx}"
                  aria-label="View ${escapeHTML(img.title || `Image ${idx + 1}`)} larger"
                >
                  <img
                    class="bonus-image-thumb"
                    src="${escapeHTML(backendAssetUrl(img.url))}"
                    data-media-src="${escapeHTML(img.url)}"
                    alt="${escapeHTML(img.title || `Bonus image ${idx + 1}`)}"
                    loading="lazy"
                    draggable="false"
                  />
                </button>
                ${
                  img.title || img.description
                    ? `<div class="bonus-media-body">
                        ${img.title ? `<h4 class="bonus-item-title">${wrapChineseInKaiti(escapeHTML(img.title))}</h4>` : ''}
                        ${img.description ? `<p class="bonus-item-desc">${wrapChineseInKaiti(escapeHTML(img.description))}</p>` : ''}
                      </div>`
                    : ''
                }
              </article>
            `
              )
              .join('')}
          </div>
        </section>
      `);
    }

    if (bonusData.files.length > 0) {
      sectionsHtml.push(`
        <section class="bonus-section-group" aria-label="Downloadable Files">
          <div class="bonus-section-header">
            <h3 class="bonus-section-heading">Downloadable Files</h3>
            <span class="bonus-section-meta">${bonusData.files.length} ${bonusData.files.length === 1 ? 'file' : 'files'} · PDF, Docs &amp; ZIP</span>
          </div>
          <div class="bonus-files-list">
            ${bonusData.files
              .map((f, idx) => {
                const extBadge = getBonusFileExtensionLabel(f);
                const displayName = f.title || f.filename || `Study File ${idx + 1}`;
                const subMeta = [f.filename && f.filename !== displayName ? f.filename : '', f.description || '']
                  .filter(Boolean)
                  .join(' · ');
                return `
                  <div class="bonus-file-row">
                    <div class="bonus-file-info">
                      <span class="bonus-file-ext" aria-hidden="true">${escapeHTML(extBadge)}</span>
                      <div class="bonus-file-text">
                        <div class="bonus-file-title">${wrapChineseInKaiti(escapeHTML(displayName))}</div>
                        ${subMeta ? `<div class="bonus-file-meta">${wrapChineseInKaiti(escapeHTML(subMeta))}</div>` : ''}
                      </div>
                    </div>
                    <button type="button" class="bonus-file-download-btn" data-bonus-file-dl="${idx}">
                      Download ${escapeHTML(extBadge)}
                    </button>
                  </div>
                `;
              })
              .join('')}
          </div>
        </section>
      `);
    }

    if (bonusData.notes.length > 0) {
      sectionsHtml.push(`
        <section class="bonus-section-group" aria-label="Study Notes">
          <div class="bonus-section-header">
            <h3 class="bonus-section-heading">Notes &amp; Study Text</h3>
            <span class="bonus-section-meta">${bonusData.notes.length} ${bonusData.notes.length === 1 ? 'note' : 'notes'}</span>
          </div>
          <div class="bonus-notes-list">
            ${bonusData.notes
              .map(
                (n) => `
              <article class="bonus-note-card">
                ${n.title ? `<h4 class="bonus-note-title">${wrapChineseInKaiti(escapeHTML(n.title))}</h4>` : ''}
                ${n.description ? `<p class="bonus-note-desc">${wrapChineseInKaiti(escapeHTML(n.description))}</p>` : ''}
                ${n.content ? `<div class="bonus-note-body">${wrapChineseInKaiti(escapeHTML(n.content))}</div>` : ''}
              </article>
            `
              )
              .join('')}
          </div>
        </section>
      `);
    }

    panel.innerHTML = `
      <div class="bonus-workspace">
        ${sectionsHtml.join('')}

        <div class="workspace-complete-bar">
          <div>
            <strong>Finished this lesson?</strong>
            <span>Mark complete and leave a lesson review for our team.</span>
          </div>
          <button type="button" class="btn btn-primary" id="btnBonusFinishLessonReview">
            ✓ Finish Lesson &amp; Leave Review
          </button>
        </div>
      </div>
    `;

    panel.dataset.renderedLessonId = lessonKey;

    // Strictly block context menus and drag-saving on view-only videos and images
    panel.querySelectorAll('[data-bonus-protected="1"]').forEach((el) => {
      el.oncontextmenu = (ev) => {
        ev.preventDefault();
        return false;
      };
    });

    // Attach media fallback chains, poster fallbacks, buffering spinner & play cover to bonus videos
    panel.querySelectorAll('video[data-bonus-video-idx]').forEach((vidEl) => {
      const idx = Number(vidEl.getAttribute('data-bonus-video-idx'));
      const item = bonusData.videos[idx];
      const stageEl = vidEl.closest('.bonus-video-stage');
      const coverEl = stageEl ? stageEl.querySelector('.bonus-video-cover') : null;
      const coverImgEl = coverEl ? coverEl.querySelector('.story-video-cover-img') : null;
      const rawItemPoster = String(vidEl.getAttribute('data-bonus-raw-poster') || '').trim();
      const itemFallbackSvg = buildBonusPosterSvg((item && item.title) || `Bonus Video ${idx + 1}`);

      if (coverImgEl) {
        let pStep = 0;
        coverImgEl.onerror = () => {
          if (window.LinguaBackend && typeof window.LinguaBackend.tryNextMediaFallback === 'function' && rawItemPoster) {
            if (window.LinguaBackend.tryNextMediaFallback(coverImgEl, rawItemPoster)) {
              return;
            }
          }
          if (pStep === 0) {
            pStep = 1;
            coverImgEl.src = 'assets/images/hsk02-ppt-01-cover-mx3ni0xj-lo14.jpg';
            return;
          }
          coverImgEl.onerror = null;
          coverImgEl.src = itemFallbackSvg;
        };
      }

      if (window.LinguaBackend && typeof window.LinguaBackend.resolvePosterWithFallback === 'function' && rawItemPoster) {
        window.LinguaBackend.resolvePosterWithFallback(vidEl, rawItemPoster, itemFallbackSvg);
      }

      const setBonusBuffering = stageEl ? attachVideoBufferingUi(vidEl, stageEl) : null;
      const hideCover = () => {
        if (coverEl) {
          coverEl.classList.add('is-hidden');
          coverEl.setAttribute('aria-hidden', 'true');
        }
      };

      const startBonusPlay = () => {
        hideCover();
        vidEl._lpUserInitiatedPlay = true;
        activateDeferredVideoElement(vidEl, 'auto');
        if (setBonusBuffering && vidEl.readyState < 2) {
          setBonusBuffering(true);
        }
        vidEl.play().catch((err) => {
          const exhausted = vidEl.dataset && vidEl.dataset.lpMediaExhausted === '1';
          if (exhausted && setBonusBuffering) {
            setBonusBuffering(false);
          } else if (err && err.name === 'NotAllowedError' && setBonusBuffering) {
            setBonusBuffering(false);
          }
        });
      };

      if (coverEl) {
        coverEl.onclick = startBonusPlay;
        coverEl.onkeydown = (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            startBonusPlay();
          }
        };
      }

      vidEl.addEventListener('pointerdown', () => activateDeferredVideoElement(vidEl, 'metadata'), { passive: true, once: true });
      vidEl.addEventListener('play', hideCover);
      vidEl.addEventListener('playing', hideCover);

      if (item && item.url && window.LinguaBackend && typeof window.LinguaBackend.attachMediaFallback === 'function') {
        const mediaSource = parseLessonVideoSource(item.url);
        const fallbackTarget = mediaSource.isExternal && mediaSource.streamUrl ? mediaSource.streamUrl : item.url;
        window.LinguaBackend.attachMediaFallback(vidEl, fallbackTarget, {
          deferLoad: true,
          onFinalError: () => {
            if (setBonusBuffering) setBonusBuffering(false);
            hideCover();
          }
        });
      }
    });

    // Attach poster fallbacks & click-to-play cover listeners for embedded Bonus videos (YouTube / Google Drive)
    panel.querySelectorAll('iframe[data-bonus-embed-idx]').forEach((embedEl) => {
      const idx = Number(embedEl.getAttribute('data-bonus-embed-idx'));
      const item = bonusData.videos[idx];
      const stageEl = embedEl.closest('.bonus-video-stage');
      const coverEl = stageEl ? stageEl.querySelector('.bonus-video-cover') : null;
      const coverImgEl = coverEl ? coverEl.querySelector('.story-video-cover-img') : null;
      const rawItemPoster = String(embedEl.getAttribute('data-bonus-raw-poster') || '').trim();
      const itemFallbackSvg = buildBonusPosterSvg((item && item.title) || `Bonus Video ${idx + 1}`);

      if (coverImgEl) {
        let pStep = 0;
        coverImgEl.onerror = () => {
          if (rawItemPoster && window.LinguaBackend && typeof window.LinguaBackend.tryNextMediaFallback === 'function') {
            if (window.LinguaBackend.tryNextMediaFallback(coverImgEl, rawItemPoster)) {
              return;
            }
          }
          if (pStep === 0) {
            pStep = 1;
            coverImgEl.src = 'assets/images/hsk02-ppt-01-cover-mx3ni0xj-lo14.jpg';
            return;
          }
          coverImgEl.onerror = null;
          coverImgEl.src = itemFallbackSvg;
        };
      }

      if (coverEl) {
        const startEmbedPlay = () => {
          coverEl.classList.add('is-hidden');
          coverEl.setAttribute('aria-hidden', 'true');
          pauseOtherLessonVideos(embedEl);
          const nextSrc = embedEl.dataset.autoplayEmbedSrc || embedEl.dataset.embedSrc || '';
          if (nextSrc && embedEl.getAttribute('src') !== nextSrc) {
            embedEl.setAttribute('src', nextSrc);
          }
        };
        coverEl.onclick = startEmbedPlay;
        coverEl.onkeydown = (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            startEmbedPlay();
          }
        };
      }
    });

    if (activeWorkspaceTab === 'bonus') {
      activateBonusTabVideos();
    }

    panel.querySelectorAll('img[data-media-src]').forEach((imgEl) => {
      const rawSrc = imgEl.getAttribute('data-media-src');
      if (rawSrc && window.LinguaBackend && typeof window.LinguaBackend.attachMediaFallback === 'function') {
        window.LinguaBackend.attachMediaFallback(imgEl, rawSrc, { deferLoad: true });
      }
    });

    if (window.LinguaBackend && typeof window.LinguaBackend.hydrateMediaElements === 'function') {
      window.LinguaBackend.hydrateMediaElements(panel);
    }

    // Wire click-to-zoom lightbox on view-only images
    panel.querySelectorAll('[data-bonus-img-open]').forEach((btn) => {
      btn.onclick = () => {
        const idx = Number(btn.getAttribute('data-bonus-img-open')) || 0;
        openBonusImageLightbox(bonusData.images, idx);
      };
    });

    // Wire strictly PDF / Docs / ZIP downloads
    panel.querySelectorAll('[data-bonus-file-dl]').forEach((btn) => {
      btn.onclick = () => {
        const idx = Number(btn.getAttribute('data-bonus-file-dl'));
        const item = bonusData.files[idx];
        if (item) {
          downloadBonusDocumentFile(item, btn);
        }
      };
    });

    const finishBtn = document.getElementById('btnBonusFinishLessonReview');
    if (finishBtn) {
      finishBtn.onclick = () => completeCurriculumLesson(lesson, { score: 100 });
    }
  }

  // --- PRACTICE RESULT MODAL ---
  function openPracticeResultModal(currentWordOrChar, lesson, chars) {
    const queue = Array.isArray(activeWritingSlotQueue) && activeWritingSlotQueue.length
      ? activeWritingSlotQueue
      : null;
    const rawWordText = String((currentWordOrChar && (currentWordOrChar.word || currentWordOrChar.character)) || '').trim();
    const glyphs = queue ? queue.map(s => s.glyph) : extractHanziGlyphs(rawWordText);
    const isMultiSlot = glyphs.length >= 2;
    const distinctWords = queue
      ? Array.from(new Set(queue.map(s => s.wordText).filter(Boolean)))
      : splitWritingWordTokens(rawWordText).map(t => t.wordText);
    const displayWordHeading =
      distinctWords.length > 3
        ? `${distinctWords.slice(0, 2).join(' · ')} +${distinctWords.length - 2} more`
        : distinctWords.join(' · ') || rawWordText;
    const watermarkText =
      distinctWords.length === 1 ? distinctWords[0] : glyphs.slice(0, 4).join('');

    let totalScore = 0;
    let badgesHtml = '';
    let exportMetaList = [];

    if (!isMultiSlot) {
      const targetCharObj = activeWritingChar || currentWordOrChar;
      const strokeVectors = getCharacterStrokeVectors(targetCharObj);
      const totalExpected = getAuthoritativeStrokeCount(targetCharObj, strokeVectors);

      const fullStrokeScores = [];
      for (let i = 0; i < totalExpected; i++) {
        if (i < drawnStrokes.length) {
          fullStrokeScores.push(strokeScores[i] !== undefined ? strokeScores[i] : evaluateSingleStroke(drawnStrokes[i], i, targetCharObj));
        } else {
          fullStrokeScores.push(0); // Un-drawn strokes score 0
        }
      }

      totalScore = Math.round(fullStrokeScores.reduce((a, b) => a + b, 0) / totalExpected);
      badgesHtml = fullStrokeScores.map(s => `<span class="stroke-badge-pill">${s}</span>`).join('');
      exportMetaList = fullStrokeScores.map(s => `[${s}]`);
    } else {
      const slotSummaries = glyphs.map((g, idx) => {
        const qEntry = queue && queue[idx];
        const wordText = (qEntry && qEntry.wordText) || rawWordText || g;
        const stored = activeWordSlotScores[idx];
        if (stored && stored.completed) {
          return { char: g, wordText, score: Number(stored.score) || 0, completed: true, snapshotUrl: stored.snapshotUrl || '' };
        }
        if (idx === activeWritingGlyphIndex && activeWritingChar) {
          const strokeVectors = getCharacterStrokeVectors(activeWritingChar);
          const totalExpected = Math.max(1, getAuthoritativeStrokeCount(activeWritingChar, strokeVectors));
          let curScore = 0;
          if (drawnStrokes.length > 0) {
            let sum = 0;
            for (let i = 0; i < totalExpected; i++) {
              if (i < drawnStrokes.length) {
                sum += strokeScores[i] !== undefined ? strokeScores[i] : evaluateSingleStroke(drawnStrokes[i], i, activeWritingChar);
              }
            }
            curScore = Math.round(sum / totalExpected);
          }
          let snap = '';
          try {
            if (canvas && drawnStrokes.length > 0) snap = canvas.toDataURL('image/png');
          } catch (_) {}
          return { char: g, wordText, score: curScore, completed: drawnStrokes.length >= totalExpected, snapshotUrl: snap };
        }
        return { char: g, wordText, score: 0, completed: false, snapshotUrl: '' };
      });

      totalScore = Math.round(slotSummaries.reduce((sum, s) => sum + s.score, 0) / Math.max(1, slotSummaries.length));

      // Group badges by word when multiple distinct words exist and total slots exceed 5
      if (distinctWords.length >= 2 && slotSummaries.length > 5) {
        const grouped = [];
        const byWord = Object.create(null);
        slotSummaries.forEach(s => {
          if (!byWord[s.wordText]) {
            byWord[s.wordText] = { wordText: s.wordText, scores: [] };
            grouped.push(byWord[s.wordText]);
          }
          byWord[s.wordText].scores.push(s.score);
        });
        badgesHtml = grouped
          .map(grp => {
            const avg = Math.round(grp.scores.reduce((a, b) => a + b, 0) / Math.max(1, grp.scores.length));
            return `<span class="stroke-badge-pill">${escapeHTML(grp.wordText)} · ${avg}%</span>`;
          })
          .join('');
        exportMetaList = grouped.map(grp => {
          const avg = Math.round(grp.scores.reduce((a, b) => a + b, 0) / Math.max(1, grp.scores.length));
          return `${grp.wordText} ${avg}%`;
        });
      } else {
        badgesHtml = slotSummaries
          .map(s => `<span class="stroke-badge-pill">${escapeHTML(s.char)} · ${s.score}%</span>`)
          .join('');
        exportMetaList = slotSummaries.map(s => `${s.char} ${s.score}%`);
      }

      if (currentWordOrChar && typeof currentWordOrChar === 'object') {
        currentWordOrChar._slotSummaries = slotSummaries;
        currentWordOrChar._exportWordTitle = displayWordHeading;
      }
    }

    const writingLessonId =
      (lesson && lesson.id) || (activeWritingLesson && activeWritingLesson.id) || (activeLesson && activeLesson.id) || '';
    const hasDrawnOrScoredWriting =
      drawnStrokes.length > 0 || Object.values(activeWordSlotScores || {}).some((s) => s && s.completed);
    if (writingLessonId && hasDrawnOrScoredWriting) {
      markWorkspaceTabSessionSatisfied(writingLessonId, 'writing');
      refreshWorkspaceTabGatingUI(lesson || activeWritingLesson || activeLesson);
    }
    if (writingLessonId) {
      trackLessonSkillExercise({
        lessonId: writingLessonId,
        skill: 'writing',
        attemptedDelta: 1,
        correctDelta: totalScore >= 70 ? 1 : 0,
        scorePct: totalScore,
        completed: totalScore >= 60,
        missedItem:
          totalScore < 70 && displayWordHeading
            ? {
                text: displayWordHeading.slice(0, 40),
                pinyin: String((currentWordOrChar && currentWordOrChar.pinyin) || '').trim().slice(0, 80),
                meaning: String((currentWordOrChar && currentWordOrChar.meaning) || '').trim().slice(0, 120)
              }
            : null
      });
    }

    let starCount = 3;
    let verdict = 'Good';
    if (totalScore >= 88) {
      starCount = 5;
      verdict = 'Excellent!';
    } else if (totalScore >= 75) {
      starCount = 4;
      verdict = 'Great Job!';
    } else if (totalScore >= 60) {
      starCount = 3;
      verdict = 'Good';
    } else if (totalScore >= 35) {
      starCount = 2;
      verdict = 'Keep Trying!';
    } else {
      starCount = 1;
      verdict = 'Needs Practice!';
    }

    let starsHtml = '';
    for (let i = 1; i <= 5; i++) {
      if (i <= starCount) {
        starsHtml += '★';
      } else {
        starsHtml += '<span class="practice-star-empty">★</span>';
      }
    }

    const tryAnotherChars = (chars || []).filter(c => c.character !== rawWordText);
    if (!tryAnotherChars.length) {
      tryAnotherChars.push(
        { character: "你好", pinyin: "nǐ hǎo" },
        { character: "谢谢", pinyin: "xiè xie" },
        { character: "再见", pinyin: "zài jiàn" }
      );
    }

    const watermarkLen = Math.max(1, watermarkText.length);
    const watermarkFontSize = watermarkLen >= 2
      ? Math.max(72, Math.round(210 / Math.max(1.2, watermarkLen * 0.78)))
      : 210;

    const existing = document.getElementById('practiceResultModal');
    if (existing) existing.remove();

    const modal = document.createElement('div');
    modal.id = 'practiceResultModal';
    modal.className = 'practice-modal-backdrop';
    modal.innerHTML = `
      <div class="practice-modal-card">
        <div class="practice-modal-header">
          <div class="practice-modal-title">
            <span>Practice <span class="chinese-kaiti" style="font-family: 'KaiTi', 'STKaiti', '楷体', 'Kaiti SC', 'Ma Shan Zheng', serif; font-size: 1.24em;">${escapeHTML(displayWordHeading)}</span></span>
          </div>
          <button type="button" class="practice-modal-close-btn" id="btnClosePracticeModal" aria-label="Close">✕</button>
        </div>

        <div class="practice-modal-inner-frame">
          <div class="practice-inner-watermark chinese-kaiti" style="font-family: 'KaiTi', 'STKaiti', '楷体', 'Kaiti SC', 'Ma Shan Zheng', serif; font-size: ${watermarkFontSize}px;">${escapeHTML(watermarkText)}</div>
          
          <div class="practice-stroke-badges-top">
            ${badgesHtml}
          </div>

          <div class="practice-stars-row">
            ${starsHtml}
          </div>

          <div class="practice-ring-wrapper">
            <svg class="practice-ring-svg" viewBox="0 0 100 100">
              <circle class="practice-ring-bg" cx="50" cy="50" r="42"></circle>
              <circle class="practice-ring-progress" id="practiceRingCircle" cx="50" cy="50" r="42"
                stroke-dasharray="264"
                stroke-dashoffset="264"
              ></circle>
            </svg>
            <div class="practice-ring-center-text">${totalScore}</div>
          </div>

          <div class="practice-verdict-text">${verdict}</div>

          <div class="practice-name-input-wrap">
            <span class="practice-name-icon">👤</span>
            <input type="text" id="practiceUserName" class="practice-name-input" placeholder="Your name (for the image)" />
          </div>

          <div class="practice-actions-grid">
            <button type="button" class="btn-practice-save" id="btnSavePracticeImage">
              📥 Save Image
            </button>
            <button type="button" class="btn-practice-again" id="btnPracticeAgain">
              🔄 Practice Again
            </button>
          </div>
        </div>

        <div class="practice-try-another-section">
          <div class="practice-try-another-label">Try another</div>
          <div class="practice-try-another-grid">
            ${tryAnotherChars.slice(0, 4).map(c => `
              <div class="try-another-char-box chinese-kaiti" data-char="${escapeHTML(c.character)}" style="font-family: 'KaiTi', 'STKaiti', '楷体', 'Kaiti SC', 'Ma Shan Zheng', serif;">
                <span class="chinese-kaiti" style="font-family: 'KaiTi', 'STKaiti', '楷体', 'Kaiti SC', 'Ma Shan Zheng', serif; font-size: ${extractHanziGlyphs(c.character).length >= 2 ? '1.1rem' : '1.45rem'};">${escapeHTML(c.character)}</span>
              </div>
            `).join('')}
          </div>
        </div>
      </div>
    `;

    document.body.appendChild(modal);

    setTimeout(() => {
      const ringCircle = document.getElementById('practiceRingCircle');
      if (ringCircle) {
        const circumference = 264;
        const offset = circumference - (totalScore / 100) * circumference;
        ringCircle.style.strokeDashoffset = offset;
      }
    }, 100);

    const closeBtn = document.getElementById('btnClosePracticeModal');
    if (closeBtn) {
      closeBtn.onclick = () => modal.remove();
    }

    const againBtn = document.getElementById('btnPracticeAgain');
    if (againBtn) {
      againBtn.onclick = () => {
        modal.remove();
        if (isMultiSlot) {
          activeWordSlotScores = {};
          activeWritingGlyphIndex = 0;
          renderWritingSection(lesson);
        } else {
          clearCanvas(activeWritingChar || currentWordOrChar);
        }
      };
    }

    const saveBtn = document.getElementById('btnSavePracticeImage');
    if (saveBtn) {
      saveBtn.onclick = () => {
        const userName = document.getElementById('practiceUserName')?.value.trim() || 'Learner';
        exportPracticeCardImage(currentWordOrChar, userName, totalScore, starCount, exportMetaList);
      };
    }

    modal.querySelectorAll('.try-another-char-box').forEach(box => {
      box.onclick = () => {
        const targetChar = String(box.dataset.char || '').trim();
        modal.remove();
        practiceAllWritingSequence = false;
        const charIndex = (chars || []).findIndex(c => c.character === targetChar);
        if (charIndex >= 0) {
          activeWritingCharIndex = charIndex;
        } else if (targetChar) {
          const customList = getCustomWordsForLesson(lesson && lesson.id).slice();
          let customIdx = customList.findIndex(item => item && item.character === targetChar);
          if (customIdx < 0) {
            customList.push({
              lessonId: (lesson && lesson.id) || '',
              order: customList.length + 1,
              character: targetChar,
              pinyin: buildWordAutoPinyin(targetChar),
              meaning: 'Practice word',
              strokeCount: 0,
              radical: '',
              strokeOrderSteps: '',
              source: 'custom'
            });
            saveCustomWordsForLesson(lesson && lesson.id, customList);
            customIdx = customList.length - 1;
          }
          activeWritingSource = 'custom';
          activeWritingCharIndex = customIdx;
        }
        activeWritingGlyphIndex = 0;
        activeWordSlotScores = {};
        activeWritingWordKey = '';
        renderWritingSection(lesson);
      };
    });
  }

  // Export Practice Image Card Download
  function exportPracticeCardImage(currentWordOrChar, userName, totalScore, starCount, badgeLabels) {
    const wordText = String(
      (currentWordOrChar && (currentWordOrChar._exportWordTitle || currentWordOrChar.word || currentWordOrChar.character)) || ''
    ).trim();
    const glyphs = extractHanziGlyphs(wordText);
    const slotSummaries = Array.isArray(currentWordOrChar && currentWordOrChar._slotSummaries)
      ? currentWordOrChar._slotSummaries
      : [];
    const isMultiWord = slotSummaries.length >= 2 || glyphs.length >= 2;
    const wmDisplayText = glyphs.slice(0, 4).join('') || wordText;

    const exportCanvas = document.createElement('canvas');
    exportCanvas.width = 600;
    exportCanvas.height = 700;
    const ectx = exportCanvas.getContext('2d');

    ectx.fillStyle = '#1c1917';
    ectx.fillRect(0, 0, 600, 700);

    ectx.fillStyle = '#fafaf9';
    ectx.beginPath();
    ectx.roundRect(40, 50, 520, 600, 24);
    ectx.fill();
    ectx.strokeStyle = '#f5d0fe';
    ectx.lineWidth = 3;
    ectx.stroke();

    ectx.textAlign = 'center';
    ectx.textBaseline = 'middle';

    const wmSize = wmDisplayText.length >= 2 ? Math.max(84, Math.round(240 / Math.max(1.2, wmDisplayText.length * 0.8))) : 240;
    ectx.font = `700 ${wmSize}px "KaiTi", "STKaiti", "楷体", "Kaiti SC", "Ma Shan Zheng", "Noto Serif SC", serif`;
    ectx.fillStyle = 'rgba(28, 25, 23, 0.05)';
    ectx.fillText(wmDisplayText, 300, 320);

    ectx.font = '700 20px "KaiTi", "STKaiti", "楷体", "Plus Jakarta Sans", sans-serif';
    ectx.fillStyle = '#292524';
    const pinyinStr = (currentWordOrChar && currentWordOrChar.pinyin) || '';
    const titleStr = `JiedeEdu Practice: ${wordText}${pinyinStr && !practiceAllWritingSequence ? ` (${pinyinStr})` : ''}`;
    ectx.fillText(titleStr.slice(0, 42), 300, 95);

    ectx.font = '600 16px "Plus Jakarta Sans", sans-serif';
    ectx.fillStyle = '#78716c';
    ectx.fillText(`Student: ${userName}`, 300, 125);

    ectx.font = 'bold 15px monospace';
    const badgesText = (badgeLabels || []).join('  ');
    ectx.fillStyle = '#c2410c';
    ectx.fillText(badgesText.slice(0, 52), 300, 165);

    ectx.font = '26px sans-serif';
    let starsStr = '';
    for (let i = 1; i <= 5; i++) starsStr += i <= starCount ? '★' : '☆';
    ectx.fillStyle = '#f59e0b';
    ectx.fillText(starsStr, 300, 205);

    ectx.beginPath();
    ectx.arc(300, 300, 48, 0, Math.PI * 2);
    ectx.strokeStyle = '#fee2e2';
    ectx.lineWidth = 9;
    ectx.stroke();

    ectx.beginPath();
    ectx.arc(300, 300, 48, -Math.PI / 2, -Math.PI / 2 + (Math.PI * 2 * (totalScore / 100)));
    ectx.strokeStyle = '#ef4444';
    ectx.lineWidth = 9;
    ectx.stroke();

    ectx.font = '900 42px "Plus Jakarta Sans", sans-serif';
    ectx.fillStyle = '#ef4444';
    ectx.fillText(`${totalScore}%`, 300, 302);

    const drawSnapshots = () => {
      const link = document.createElement('a');
      link.download = `${wordText || 'writing'}_practice_${userName.replace(/\s+/g, '_')}.png`;
      link.href = exportCanvas.toDataURL('image/png');
      link.click();
    };

    const withSnapshots = isMultiWord ? slotSummaries.filter(s => s && s.snapshotUrl) : [];
    if (isMultiWord && withSnapshots.length > 0) {
      const count = Math.min(4, withSnapshots.length);
      const boxSize = Math.min(180, Math.floor(440 / count) - 10);
      const totalWidth = count * boxSize + (count - 1) * 12;
      const startX = Math.round((600 - totalWidth) / 2);
      const yPos = 405;
      let loadedCount = 0;

      withSnapshots.slice(0, count).forEach((slot, idx) => {
        const img = new Image();
        img.onload = () => {
          const xPos = startX + idx * (boxSize + 12);
          ectx.strokeStyle = '#fed7aa';
          ectx.lineWidth = 2;
          ectx.strokeRect(xPos, yPos, boxSize, boxSize);
          ectx.drawImage(img, xPos, yPos, boxSize, boxSize);
          loadedCount++;
          if (loadedCount === count) drawSnapshots();
        };
        img.onerror = () => {
          loadedCount++;
          if (loadedCount === count) drawSnapshots();
        };
        img.src = slot.snapshotUrl;
      });
      return;
    }

    if (canvas) {
      ectx.drawImage(canvas, 180, 380, 240, 240);
    }
    drawSnapshots();
  }

  // --- Active "Continue Lesson" Banner ---
  function renderContinueLessonBanner() {
    const container = document.getElementById('curriculumListSection') || document.querySelector('.container.section');
    if (!container) return;

    const existingBanner = document.getElementById('continueLessonBanner');
    if (existingBanner) existingBanner.remove();

    const saved = getSavedLearningState();
    let targetLessonId = saved.lastLessonId;
    let savedTab = saved.lastLessonTab;
    let savedVideoIndex = saved.lastLessonVideoIndex;

    // Fallback to legacy localStorage key if signed-out / unmigrated
    if (!targetLessonId) {
      try {
        const raw = localStorage.getItem('linguapath_active_lesson');
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && parsed.id) {
            targetLessonId = String(parsed.id || '').trim();
            savedTab = String(parsed.tab || '').trim().toLowerCase();
            savedVideoIndex = Math.max(0, Math.floor(Number(parsed.videoIndex) || 0));
          }
        }
      } catch (_) {}
    }

    if (!targetLessonId) return;

    const lessonObj = allLessons.find((l) => isSameLessonId(l.id, targetLessonId));
    if (!lessonObj) {
      if (loadedFromStoreOrRepo) {
        try {
          localStorage.removeItem('linguapath_active_lesson');
        } catch (_) {}
      }
      return;
    }

    if (!isLessonVisibleForStudents(lessonObj) || !canUserAccessLesson(lessonObj)) {
      return;
    }

    const lessonVideos = getLessonVideoItems(lessonObj);
    const clampedVideoIndex = Math.max(0, Math.min(Math.max(0, lessonVideos.length - 1), savedVideoIndex));
    const tabProgressState = computeLessonTabProgressState(lessonObj);
    const launchInfo = getLessonLaunchInfo(lessonObj);
    let effectiveTab = launchInfo.mode === 'continue'
      ? launchInfo.targetTab
      : WORKSPACE_TAB_LABELS[savedTab]
      ? savedTab
      : tabProgressState.orderedTabs[0] || 'video';
    if (!isLessonTabLockBypassed()) {
      const ord = tabProgressState.orderedTabs;
      const reqIdx = ord.indexOf(effectiveTab);
      const maxIdx = ord.indexOf(tabProgressState.highestUnlockedTab);
      if (reqIdx === -1 || (maxIdx >= 0 && reqIdx > maxIdx)) {
        effectiveTab = tabProgressState.highestUnlockedTab || ord[0];
      }
    }
    const tabLabel = WORKSPACE_TAB_LABELS[effectiveTab] || 'Lesson Video';
    const completedVids = lessonVideos.reduce(
      (acc, _, idx) => acc + (getVideoWatchStatus(lessonObj.id, idx).status === 'complete' ? 1 : 0),
      0
    );

    const resumeParts = [tabLabel];
    if (launchInfo.pct > 0) {
      resumeParts.push(`${launchInfo.pct}% done`);
    }
    if (effectiveTab === 'video' && lessonVideos.length >= 2) {
      resumeParts.push(`Part ${clampedVideoIndex + 1} of ${lessonVideos.length}`);
    }
    if (lessonVideos.length >= 2 && completedVids > 0) {
      resumeParts.push(`${completedVids}/${lessonVideos.length} watched`);
    }

    const bannerBtnLabel =
      launchInfo.mode === 'restart' ? '🔄 Restart Lesson →' : '🚀 Continue Lesson Now →';

    const banner = document.createElement('div');
    banner.id = 'continueLessonBanner';
    banner.className = 'continue-lesson-card';
    banner.innerHTML = `
      <div>
        <div class="continue-badge-tag">${launchInfo.mode === 'restart' ? '✓ Lesson Completed (100%)' : '⚡ Active Lesson in Progress'}</div>
        <div class="continue-title-group">
          <h3 class="continue-title">${escapeHTML(lessonObj.title || 'Lesson in Progress')}</h3>
          ${lessonObj.chineseTitle ? `<span class="continue-chinese-title chinese-kaiti" style="font-family: 'KaiTi', 'STKaiti', '楷体', 'Kaiti SC', 'Ma Shan Zheng', serif;">${escapeHTML(lessonObj.chineseTitle)}</span>` : ''}
        </div>
        <div class="continue-meta">
          ${escapeHTML(getLessonCourse(lessonObj))} • ${escapeHTML(lessonObj.level || getLessonCourse(lessonObj))} • <span class="continue-resume-detail">Resume: ${escapeHTML(resumeParts.join(' · '))}</span>
        </div>
      </div>
      <div class="continue-action-btns">
        <button type="button" class="btn-continue-primary" id="btnContinueActiveLesson">
          ${bannerBtnLabel}
        </button>
        <button type="button" class="btn-continue-clear" id="btnDismissContinueBanner" title="Dismiss active lesson banner">
          ✕
        </button>
      </div>
    `;

    const grid = document.getElementById('lessonsGrid') || container.querySelector('.lesson-grid');
    if (grid) {
      grid.parentNode.insertBefore(banner, grid);
    } else {
      container.prepend(banner);
    }

    const continueBtn = document.getElementById('btnContinueActiveLesson');
    if (continueBtn) {
      continueBtn.onclick = () => {
        handleStartLessonClick(lessonObj.id, launchInfo.mode, { videoIndex: clampedVideoIndex });
      };
    }

    const dismissBtn = document.getElementById('btnDismissContinueBanner');
    if (dismissBtn) {
      dismissBtn.onclick = () => {
        banner.remove();
        saveUserLearningState({ clearLastLesson: true }, { immediate: true, silent: true });
      };
    }
  }

  // --- Excel Data Management Toolbar & Modal ---
  function renderExcelManagerToolbar() {
    const existingToolbar = document.getElementById('excelManagerToolbar');
    if (existingToolbar) existingToolbar.remove();
  }

  function setExcelStatusBanner(text, tone = 'info') {
    const el = document.getElementById('excelManagerStatusBanner');
    if (!el) return;
    el.className = `lp-feedback lp-feedback-${tone}`;
    el.style.display = 'block';
    el.textContent = text;
  }

  function renderExcelPricingTableRows() {
    const listWrap = document.getElementById('excelPricingTableBody');
    if (!listWrap) return;

    const lessonsList = Array.isArray(allLessons) ? allLessons : [];
    if (!lessonsList.length) {
      listWrap.innerHTML = `<div style="padding:14px; text-align:center; color:#64748b; font-size:0.9rem;">No lessons currently in curriculum. Add lessons from the Admin Portal or upload an Excel file above.</div>`;
      return;
    }
    listWrap.innerHTML = lessonsList
      .map((l, idx) => {
        const id = String(l.id || `lesson-${idx + 1}`).trim();
        const pricing = resolveLessonPricing(l);
        const courseName = getLessonCourse(l);
        const exCount = getLessonExerciseCountLocal(id);
        const hasEx = exCount > 0;
        const explicitPracticeNum = Number(pricing.practicePrice) >= 0 ? Math.round(Number(pricing.practicePrice)) : 0;
        const disablePractice = pricing.accessType === 'free' || !hasEx;
        return `
          <div class="excel-pricing-row" data-pricing-row="${escapeHTML(id)}" data-has-ex="${hasEx ? '1' : '0'}">
            <div class="excel-pricing-info">
              <strong>${escapeHTML(l.title || id)}</strong>
              <span>${escapeHTML(courseName)} (${escapeHTML(id)}) · ${exCount} exercise${exCount === 1 ? '' : 's'}</span>
            </div>
            <div class="excel-pricing-controls" style="flex-wrap: wrap;">
              <select class="lp-inline-select" data-pricing-access="${escapeHTML(id)}" data-has-ex="${hasEx ? '1' : '0'}" aria-label="Access type for ${escapeHTML(l.title || id)}">
                <option value="free" ${pricing.accessType === 'free' ? 'selected' : ''}>Free</option>
                <option value="paid" ${pricing.accessType === 'paid' ? 'selected' : ''}>Paid</option>
              </select>
              <div class="excel-price-input-wrap" title="Full Lesson Price (Kyat)">
                <span>Full Kyat</span>
                <input
                  type="text"
                  inputmode="numeric"
                  class="lp-inline-price"
                  data-pricing-price="${escapeHTML(id)}"
                  value="${pricing.accessType === 'free' ? 0 : Number(pricing.price).toLocaleString()}"
                  ${pricing.accessType === 'free' ? 'disabled' : ''}
                  aria-label="Full price in Kyat for ${escapeHTML(l.title || id)}"
                  placeholder="0"
                />
              </div>
              <div class="excel-price-input-wrap" title="${hasEx ? 'Practice Only price (blank/0 = 0 Kyat)' : 'No exercises in this lesson'}">
                <span>Practice</span>
                <input
                  type="text"
                  inputmode="numeric"
                  class="lp-inline-price"
                  data-pricing-practice="${escapeHTML(id)}"
                  value="${!disablePractice && explicitPracticeNum > 0 ? explicitPracticeNum.toLocaleString() : ''}"
                  ${disablePractice ? 'disabled' : ''}
                  aria-label="Practice Only price in Kyat for ${escapeHTML(l.title || id)}"
                  placeholder="${hasEx ? (pricing.accessType === 'free' ? 'Free' : '0') : '0 exercises'}"
                />
              </div>
            </div>
          </div>
        `;
      })
      .join('');

    listWrap.querySelectorAll('[data-pricing-access]').forEach((sel) => {
      sel.onchange = () => {
        const lid = sel.dataset.pricingAccess;
        const hasEx = sel.dataset.hasEx === '1';
        const priceInput = listWrap.querySelector(`[data-pricing-price="${lid}"]`);
        const practiceInput = listWrap.querySelector(`[data-pricing-practice="${lid}"]`);
        if (priceInput) {
          if (sel.value === 'free') {
            priceInput.value = '0';
            priceInput.disabled = true;
          } else {
            priceInput.disabled = false;
            const parsed = Number(String(priceInput.value).replace(/[^0-9]/g, ''));
            if (!parsed) priceInput.value = '75,000';
          }
        }
        if (practiceInput) {
          if (sel.value === 'free' || !hasEx) {
            practiceInput.value = '';
            practiceInput.disabled = true;
          } else {
            practiceInput.disabled = false;
          }
        }
      };
    });

    listWrap.querySelectorAll('.lp-inline-price').forEach((priceInput) => {
      priceInput.addEventListener('blur', () => {
        const cleaned = String(priceInput.value || '').replace(/,/g, '').replace(/[^0-9]/g, '');
        if (!cleaned && priceInput.dataset.pricingPractice !== undefined) {
          priceInput.value = '';
          return;
        }
        const raw = Number(cleaned);
        if (!isNaN(raw) && raw >= 0) {
          priceInput.value = raw === 0 && priceInput.dataset.pricingPractice !== undefined ? '' : raw.toLocaleString();
        }
      });
    });
  }

  function openExcelManagerModal() {
    const existingModal = document.getElementById('excelManagerModal');
    if (existingModal) existingModal.remove();

    const modal = document.createElement('div');
    modal.id = 'excelManagerModal';
    modal.className = 'excel-modal-backdrop';
    modal.innerHTML = `
      <div class="excel-modal-card">
        <div class="excel-modal-header">
          <div class="excel-modal-title">
            <span>📊 Lesson Upload &amp; Free / Paid Pricing</span>
          </div>
          <button type="button" class="excel-modal-close-btn" id="btnCloseExcelModal" aria-label="Close">✕</button>
        </div>

        <p style="font-size: 0.92rem; color: var(--text-muted, #64748b); margin-bottom: 14px; line-height: 1.5;">
          Export or upload HSK Mandarin lessons (.xlsx / .csv) and choose which lessons are Free vs. Paid (Kyat).
          <a href="admin.html#lessons" data-desktop-portal-only="true" style="font-weight: 700; color: #ea580c; margin-left: 6px; text-decoration: none;">Open Full Admin CMS →</a>
        </p>

        <div id="excelManagerStatusBanner" style="display:none; margin-bottom: 14px;"></div>

        <div class="excel-grid-cards">
          <!-- Download Option -->
          <div class="excel-option-box">
            <div class="excel-option-title">📥 1. Export Lessons Data to Excel / CSV</div>
            <div class="excel-option-desc">
              Download the complete curriculum dataset (including <code>accessType</code> and <code>price</code> columns) to edit offline.
            </div>
            <div style="display: flex; gap: 10px; flex-wrap: wrap;">
              <button type="button" class="btn-excel-action btn-excel-download" id="btnExportExcelFile">
                📥 Download Lessons.xlsx
              </button>
              <button type="button" class="btn-excel-action btn-excel-download" id="btnExportCsvFile" style="background: #0284c7;">
                📄 Download Lessons.csv
              </button>
            </div>
          </div>

          <!-- Upload Option -->
          <div class="excel-option-box">
            <div class="excel-option-title">📤 2. Upload Updated Excel / CSV File</div>
            <div class="excel-option-desc">
              Upload your updated workbook (.xlsx or .csv). After uploading, review Free / Paid lesson access right below.
            </div>
            <input type="file" id="excelFileInput" class="excel-file-input" accept=".xlsx, .xls, .csv" />
            <button type="button" class="btn-excel-action btn-excel-upload" id="btnUploadExcelFile">
              📤 Upload &amp; Import Lessons
            </button>
          </div>

          <!-- Free vs Paid Pricing Editor -->
          <div class="excel-option-box">
            <div class="excel-option-title-row">
              <div>
                <div class="excel-option-title">🏷️ 3. Set Free / Paid Lessons &amp; Pricing</div>
                <div class="excel-option-desc" style="margin-bottom: 8px;">
                  Choose which lessons are Free for all learners and which require a Paid subscription or single-lesson unlock.
                </div>
              </div>
              <button type="button" class="btn-excel-action btn-excel-download" id="btnSaveLessonPricing" style="width: auto; padding: 10px 18px;">
                💾 Save Free / Paid Settings
              </button>
            </div>
            <div id="excelPricingTableBody" class="excel-pricing-table"></div>
          </div>

          <!-- Reset Option -->
          <div class="excel-option-box" style="padding: 14px 20px;">
            <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;">
              <div>
                <div class="excel-option-title" style="font-size: 0.95rem; margin: 0;">🔄 Reset Uploaded Curriculum</div>
                <div class="excel-option-desc" style="margin: 0; font-size: 0.82rem;">Revert custom uploaded curriculum &amp; local pricing back to defaults.</div>
              </div>
              <button type="button" class="btn-excel-action btn-excel-reset" id="btnResetDefaultLessons" style="width: auto; padding: 8px 16px; font-size: 0.85rem;">
                Reset
              </button>
            </div>
          </div>
        </div>
      </div>
    `;

    document.body.appendChild(modal);
    renderExcelPricingTableRows();

    const closeBtn = document.getElementById('btnCloseExcelModal');
    if (closeBtn) closeBtn.onclick = () => modal.remove();

    const exportBtn = document.getElementById('btnExportExcelFile');
    if (exportBtn) exportBtn.onclick = () => exportLessonsToExcel('xlsx');

    const exportCsvBtn = document.getElementById('btnExportCsvFile');
    if (exportCsvBtn) exportCsvBtn.onclick = () => exportLessonsToExcel('csv');

    const uploadBtn = document.getElementById('btnUploadExcelFile');
    if (uploadBtn) {
      uploadBtn.onclick = () => {
        const fileInput = document.getElementById('excelFileInput');
        if (!fileInput || !fileInput.files.length) {
          setExcelStatusBanner('Please choose an Excel (.xlsx) or CSV (.csv) file first.', 'error');
          return;
        }
        importLessonsFromExcel(fileInput.files[0]);
      };
    }

    const savePricingBtn = document.getElementById('btnSaveLessonPricing');
    if (savePricingBtn) {
      savePricingBtn.onclick = async () => {
        const rows = document.querySelectorAll('#excelPricingTableBody [data-pricing-row]');
        const localMap = getLocalPricingOverrides();
        const catalogItems = [];

        rows.forEach((row) => {
          const lid = row.dataset.pricingRow;
          const accessSel = row.querySelector(`[data-pricing-access="${lid}"]`);
          const priceInput = row.querySelector(`[data-pricing-price="${lid}"]`);
          const practiceInput = row.querySelector(`[data-pricing-practice="${lid}"]`);
          const accessType = accessSel?.value === 'paid' ? 'paid' : 'free';
          const rawPriceStr = String(priceInput?.value || '').replace(/,/g, '').replace(/[^0-9.]/g, '');
          const price = accessType === 'free' ? 0 : Math.max(0, Number(rawPriceStr) || 75000);
          const hasEx = getLessonExerciseCountLocal(lid) > 0;
          const rawPracStr = String(practiceInput?.value || '').replace(/,/g, '').replace(/[^0-9.]/g, '');
          const practicePrice = accessType === 'free' || !hasEx ? 0 : Math.max(0, Number(rawPracStr) || 0);
          const nowIso = new Date().toISOString();
          localMap[lid] = { accessType, price, practicePrice, updatedAt: nowIso, _pendingServerSync: true };

          const lessonObj = allLessons.find((l) => String(l.id || '').trim() === lid);
          if (lessonObj) {
            lessonObj.accessType = accessType;
            lessonObj.price = price;
            lessonObj.practicePrice = practicePrice;
          }
          catalogItems.push({
            lessonId: lid,
            title: lessonObj?.title || lid,
            course: getLessonCourse(lessonObj),
            accessType,
            price,
            practicePrice,
            hasExercises: hasEx
          });
        });

        try {
          localStorage.setItem('linguapath_local_lesson_pricing', JSON.stringify(localMap));
          if (window.LinguaContentStore && typeof window.LinguaContentStore.saveLessonsSheets === 'function') {
            await window.LinguaContentStore.saveLessonsSheets({
              Lessons: allLessons,
              Exercises: allExercises,
              Writing: allWriting,
              Vocabulary: allVocabulary,
              Pronunciation: allPronunciation,
              Bonus: allBonus
            });
          }
        } catch (e) {}

        renderLessonGrid();

        const authState = window.LinguaAuth ? window.LinguaAuth.getState() : null;
        if (authState && authState.isAdmin && window.LinguaAuth.saveLessonCatalogItems) {
          savePricingBtn.disabled = true;
          savePricingBtn.textContent = 'Publishing…';
          try {
            await window.LinguaAuth.saveLessonCatalogItems(catalogItems);
            try { localStorage.removeItem('linguapath_local_lesson_pricing'); } catch (_) {}
            setExcelStatusBanner('Saved & published Free/Paid settings live to Excel & Database!', 'success');
            if (window.LinguaAuthUI) window.LinguaAuthUI.showToast('Lesson Free/Paid pricing synced to Excel & DB.');
          } catch (err) {
            setExcelStatusBanner('Saved locally, but server sync failed: ' + (err instanceof Error ? err.message : String(err)), 'error');
          } finally {
            savePricingBtn.disabled = false;
            savePricingBtn.textContent = '💾 Save Free / Paid Settings';
          }
        } else {
          setExcelStatusBanner(
            'Free/Paid settings applied on this browser. Sign in with your Admin account to publish them live for all learners.',
            'info'
          );
          if (window.LinguaAuthUI) window.LinguaAuthUI.showToast('Pricing saved locally.');
        }
      };
    }

    const resetBtn = document.getElementById('btnResetDefaultLessons');
    if (resetBtn) {
      resetBtn.onclick = async () => {
        localStorage.removeItem('linguapath_custom_lessons');
        localStorage.removeItem('linguapath_local_lesson_pricing');
        if (window.LinguaContentStore && typeof window.LinguaContentStore.clearDraft === 'function') {
          try {
            await window.LinguaContentStore.clearDraft('lessons');
          } catch (_) {}
        }
        setExcelStatusBanner('Local draft cleared. Reloading from Excel & Database…', 'info');
        setTimeout(() => window.location.reload(), 600);
      };
    }
  }

  // --- Export Lessons to Excel / CSV ---
  async function exportLessonsToExcel(format = 'xlsx') {
    if (typeof XLSX === 'undefined' && window.LinguaContentStore && typeof window.LinguaContentStore.ensureXlsxLoaded === 'function') {
      await window.LinguaContentStore.ensureXlsxLoaded().catch(() => null);
    }
    if (typeof XLSX === 'undefined') {
      setExcelStatusBanner('SheetJS library could not be loaded. Please try again in a moment.', 'error');
      return;
    }

    const rawLessonsList = Array.isArray(allLessons) ? allLessons : [];
    const exportLessonsList = rawLessonsList.map((l) => {
      const pricing = resolveLessonPricing(l);
      const explicitPrac = Number(l.practicePrice) > 0 ? Math.round(Number(l.practicePrice)) : 0;
      return {
        ...l,
        accessType: pricing.accessType,
        price: pricing.price,
        practicePrice: pricing.accessType === 'paid' && pricing.hasExercises ? explicitPrac : 0
      };
    });
    const exportExercisesList = Array.isArray(allExercises) ? allExercises : [];
    const exportWritingList = Array.isArray(allWriting) ? allWriting : [];

    const wb = XLSX.utils.book_new();

    const lessonsSheet = XLSX.utils.json_to_sheet(exportLessonsList);
    XLSX.utils.book_append_sheet(wb, lessonsSheet, 'Lessons');

    const exercisesSheet = XLSX.utils.json_to_sheet(exportExercisesList);
    XLSX.utils.book_append_sheet(wb, exercisesSheet, 'Exercises');

    const writingSheet = XLSX.utils.json_to_sheet(exportWritingList);
    XLSX.utils.book_append_sheet(wb, writingSheet, 'Writing');

    if (allVocabulary && allVocabulary.length) {
      const vocabSheet = XLSX.utils.json_to_sheet(allVocabulary);
      XLSX.utils.book_append_sheet(wb, vocabSheet, 'Vocabulary');
    }

    if (allPronunciation && allPronunciation.length) {
      const pronSheet = XLSX.utils.json_to_sheet(allPronunciation);
      XLSX.utils.book_append_sheet(wb, pronSheet, 'Pronunciation');
    }

    if (allBonus && allBonus.length) {
      const bonusSheet = XLSX.utils.json_to_sheet(allBonus);
      XLSX.utils.book_append_sheet(wb, bonusSheet, 'Bonus');
    }

    if (format === 'csv') {
      const csvContent = XLSX.utils.sheet_to_csv(lessonsSheet);
      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = 'JiedeEdu_Mandarin_Lessons.csv';
      link.click();
    } else {
      XLSX.writeFile(wb, 'JiedeEdu_Mandarin_Lessons.xlsx');
    }
  }

  // --- Import Lessons from Excel / CSV ---
  function importLessonsFromExcel(file) {
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (e) => {
      try {
        const data = new Uint8Array(e.target.result);
        if (typeof XLSX === 'undefined' && window.LinguaContentStore && typeof window.LinguaContentStore.ensureXlsxLoaded === 'function') {
          await window.LinguaContentStore.ensureXlsxLoaded().catch(() => null);
        }
        if (typeof XLSX === 'undefined') {
          setExcelStatusBanner('SheetJS library could not be loaded.', 'error');
          return;
        }

        const workbook = XLSX.read(data, { type: 'array' });
        if (!workbook.SheetNames.includes('Lessons') && !workbook.SheetNames.length) {
          setExcelStatusBanner('Error: Uploaded file does not contain valid lesson data.', 'error');
          return;
        }

        const mainSheetName = workbook.SheetNames.includes('Lessons') ? 'Lessons' : workbook.SheetNames[0];
        const newLessons = XLSX.utils.sheet_to_json(workbook.Sheets[mainSheetName], { defval: '' });

        if (!newLessons.length) {
          setExcelStatusBanner('Error: Uploaded file contains 0 lesson rows.', 'error');
          return;
        }

        const newExercises = workbook.SheetNames.includes('Exercises') ? XLSX.utils.sheet_to_json(workbook.Sheets['Exercises'], { defval: '' }) : allExercises;
        const newWriting = workbook.SheetNames.includes('Writing') ? XLSX.utils.sheet_to_json(workbook.Sheets['Writing'], { defval: '' }) : allWriting;
        const newVocabulary = workbook.SheetNames.includes('Vocabulary') ? XLSX.utils.sheet_to_json(workbook.Sheets['Vocabulary'], { defval: '' }) : allVocabulary;
        const newPronunciation = workbook.SheetNames.includes('Pronunciation') ? XLSX.utils.sheet_to_json(workbook.Sheets['Pronunciation'], { defval: '' }) : allPronunciation;
        const newBonus = workbook.SheetNames.includes('Bonus') ? XLSX.utils.sheet_to_json(workbook.Sheets['Bonus'], { defval: '' }) : allBonus;

        allLessons = newLessons.map((l) => {
          const p = resolveLessonPricing(l);
          return { ...l, accessType: p.accessType, price: p.price };
        });
        allExercises = newExercises;
        allWriting = newWriting;
        allVocabulary = newVocabulary;
        allPronunciation = newPronunciation;
        allBonus = (newBonus || []).map(normalizeBonusRow);

        const customPayload = {
          sheets: {
            Lessons: allLessons,
            Exercises: allExercises,
            Writing: allWriting,
            Vocabulary: allVocabulary,
            Pronunciation: allPronunciation,
            Bonus: allBonus
          }
        };

        let syncOk = false;
        if (window.LinguaContentStore && typeof window.LinguaContentStore.saveLessonsSheets === 'function') {
          try {
            const syncRes = await window.LinguaContentStore.saveLessonsSheets({
              Lessons: allLessons,
              Exercises: allExercises,
              Writing: allWriting,
              Vocabulary: allVocabulary,
              Pronunciation: allPronunciation,
              Bonus: allBonus
            });
            syncOk = Boolean(syncRes && syncRes.syncedToServer);
          } catch (syncErr) {
            console.warn('Server workbook sync note:', syncErr);
          }
        }

        if (!syncOk) {
          localStorage.setItem('linguapath_custom_lessons', JSON.stringify(customPayload));
        }

        if (window.LinguaAuth && typeof window.LinguaAuth.syncValidLessonIds === 'function') {
          window.LinguaAuth.syncValidLessonIds(allLessons, { allowEmpty: true, exercises: allExercises });
        }

        renderCourseSidebar();
        renderLessonGrid();
        renderContinueLessonBanner();
        renderExcelPricingTableRows();

        setExcelStatusBanner(
          `Imported ${allLessons.length} lessons from "${file.name}". Review Free / Paid status in Section 3 below and click "Save Free / Paid Settings".`,
          'success'
        );
        if (window.LinguaAuthUI) {
          window.LinguaAuthUI.showToast(`Imported ${allLessons.length} lessons.`);
        }
      } catch (err) {
        setExcelStatusBanner('Failed to parse file: ' + err.message, 'error');
      }
    };
    reader.readAsArrayBuffer(file);
  }

  // --- Deep Linking Handler ---
  function handleUrlParams() {
    const params = new URLSearchParams(window.location.search);
    const subjectParam = params.get('subject');
    const courseParam = params.get('course') || params.get('category');
    const lessonParam = params.get('lesson');
    const managePricingParam = params.get('managePricing');

    let targetLessonObj = null;

    if (lessonParam) {
      const candidate = allLessons.find((l) => isSameLessonId(l.id, lessonParam));
      if (candidate && isLessonVisibleForStudents(candidate)) {
        targetLessonObj = candidate;
      }
    }

    const configuredSubjects = getConfiguredSubjectsForLessons();
    if (targetLessonObj) {
      activeSubjectId = getLessonSubject(targetLessonObj) || 'chinese';
    } else if (subjectParam) {
      const normSubject = normalizeSubjectSlug(subjectParam);
      const matchedSubject = configuredSubjects.find((s) => s.id === normSubject);
      activeSubjectId = matchedSubject ? matchedSubject.id : (normSubject || 'chinese');
    } else {
      activeSubjectId = 'chinese';
    }

    updateLessonsSubjectHero();

    const courses = computeCoursesList();

    if (targetLessonObj) {
      activeCourseName = getLessonCourse(targetLessonObj);
    } else if (courseParam) {
      const matchedCourse = courses.find((c) => courseKeySlug(c) === courseKeySlug(courseParam));
      activeCourseName = matchedCourse || courses[0] || '';
    } else {
      activeCourseName = courses[0] || '';
    }

    renderCourseSidebar();
    renderLessonGrid();
    renderContinueLessonBanner();
    initialUrlParamsApplied = true;
    ensureFreshDataForEmptySubject();

    if (managePricingParam === '1') {
      openExcelManagerModal();
    }

    if (targetLessonObj) {
      openLessonWorkspace(targetLessonObj.id, false);
    }
  }

  const forcedSubjectRefreshKeys = new Set();
  async function ensureFreshDataForEmptySubject() {
    const subj = normalizeSubjectSlug(activeSubjectId) || 'chinese';
    if (!subj) return;
    const courses = computeCoursesList();
    const visibleAll = getVisibleLessonsList();
    const visibleForSubj = visibleAll.filter((l) => getLessonSubject(l) === subj);
    const activeSlug = courseKeySlug(activeCourseName);
    const visibleForActiveCourse = activeSlug
      ? visibleAll.filter((l) => courseKeySlug(getLessonCourse(l)) === activeSlug)
      : [];
    const needsRefresh =
      courses.length === 0 ||
      visibleForSubj.length === 0 ||
      (Boolean(activeSlug) && visibleForActiveCourse.length === 0);
    if (!needsRefresh) return;

    const refreshKey = `${subj}::${activeSlug || '__none__'}`;
    if (forcedSubjectRefreshKeys.has(refreshKey)) return;
    forcedSubjectRefreshKeys.add(refreshKey);

    try {
      const tasks = [];
      if (window.LinguaBackend && typeof window.LinguaBackend.refreshSiteConfigInBackground === 'function') {
        tasks.push(
          window.LinguaBackend
            .refreshSiteConfigInBackground(getSiteConfigForLessons(), true)
            .catch(() => null)
        );
      } else if (window.LinguaBackend && typeof window.LinguaBackend.loadSiteConfigFast === 'function') {
        tasks.push(window.LinguaBackend.loadSiteConfigFast({ force: true }).catch(() => null));
      }
      if (visibleForSubj.length === 0 || (Boolean(activeSlug) && visibleForActiveCourse.length === 0)) {
        tasks.push(
          loadLessonsWorkbook({
            forceNetwork: true,
            skipDraft: shouldSkipAdminDraftForLessons()
          }).catch(() => null)
        );
      }
      if (!tasks.length) return;
      await Promise.allSettled(tasks);
      const nextCourses = computeCoursesList();
      if (!nextCourses.some((c) => courseKeySlug(c) === courseKeySlug(activeCourseName))) {
        activeCourseName = nextCourses[0] || '';
      }
      updateLessonsSubjectHero();
      renderCourseSidebar();
      renderLessonGrid();
      renderContinueLessonBanner();
    } catch (_) {}
  }

  let lessonsListenersBound = false;
  let workerSyncedLessonsOnce = false;

  function refreshAuthDependentLessonViews(authState) {
    renderCourseSidebar();
    renderLessonGrid();
    renderContinueLessonBanner();
    if (activeLesson) {
      renderWorkspaceHeader(activeLesson);
      refreshLessonVideoSidebarBadges(activeLesson);
      refreshWorkspaceTabGatingUI(activeLesson);
    }
    if (pendingDeepLinkLessonId && authState && authState.ready) {
      const lid = pendingDeepLinkLessonId;
      pendingDeepLinkLessonId = null;
      openLessonWorkspace(lid, false);
    }
  }

  // --- Initialization ---
  async function init() {
    setupWorkspaceTabs();
    activeSubjectId = readInitialSubjectFromUrl();
    if (activeSubjectId !== 'chinese') {
      const cfgCourses = computeCoursesList();
      if (!cfgCourses.some((c) => courseKeySlug(c) === courseKeySlug(activeCourseName))) {
        activeCourseName = cfgCourses[0] || '';
      }
    }
    updateLessonsSubjectHero();

    if (!lessonsListenersBound) {
      lessonsListenersBound = true;

      const refreshPricingViews = () => {
        applyLocalPricingOverrides(allLessons);
        const urlSubject = new URLSearchParams(window.location.search).get('subject');
        if (!activeLesson && urlSubject) {
          const normUrlSubject = normalizeSubjectSlug(urlSubject);
          if (normUrlSubject && activeSubjectId !== normUrlSubject) {
            activeSubjectId = normUrlSubject;
          }
        }
        updateLessonsSubjectHero();
        const urlCourse = new URLSearchParams(window.location.search).get('course') || new URLSearchParams(window.location.search).get('category');
        if (!activeLesson && urlCourse) {
          const available = computeCoursesList();
          const matchedCourse = available.find((c) => courseKeySlug(c) === courseKeySlug(urlCourse));
          if (matchedCourse) activeCourseName = matchedCourse;
        }
        renderCourseSidebar();
        renderLessonGrid();
        renderContinueLessonBanner();
        if (activeLesson) {
          if (!isLessonVisibleForStudents(activeLesson)) {
            closeLessonWorkspace(false);
          } else {
            renderWorkspaceHeader(activeLesson);
          }
        }
      };

      window.addEventListener('lingua-site-config-change', refreshPricingViews);
      window.addEventListener('lingua-site-config-updated', refreshPricingViews);
      window.addEventListener('linguapath-catalog-synced', refreshPricingViews);

      try {
        if ('BroadcastChannel' in window) {
          const syncChannel = new BroadcastChannel('lingua-sync');
          syncChannel.onmessage = (event) => {
            if (event?.data?.type === 'site-config') {
              if (event.data.config && typeof event.data.config === 'object') {
                window.__INITIAL_SITE_CONFIG_CACHE__ = event.data.config;
              }
              refreshPricingViews();
            }
          };
        }
      } catch (_) {}

      window.addEventListener('storage', (e) => {
        if (
          e.key === 'linguapath_site_config_v1' ||
          e.key === 'linguapath_pub_cache_site_config_v1' ||
          e.key === 'linguapath_sync_timestamp' ||
          e.key === 'linguapath_local_lesson_pricing' ||
          e.key === 'linguapath_excel_overlay_v1'
        ) {
          try {
            const toMs = (v) => {
              if (!v) return 0;
              if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
              if (typeof v === 'object' && typeof v.seconds === 'number') return v.seconds * 1000;
              const p = Date.parse(String(v));
              return Number.isFinite(p) ? p : 0;
            };
            const cands = [];
            const pubRaw = localStorage.getItem('linguapath_pub_cache_site_config_v1');
            if (pubRaw) { const p = JSON.parse(pubRaw); if (p?.config) cands.push(p.config); }
            const freshRaw = localStorage.getItem('linguapath_site_config_v1');
            if (freshRaw) { const c = JSON.parse(freshRaw); if (c) cands.push(c); }
            const ovRaw = localStorage.getItem('linguapath_excel_overlay_v1');
            if (ovRaw) { const ov = JSON.parse(ovRaw); if (ov?.siteConfig) cands.push(ov.siteConfig); }
            cands.sort((a, b) => toMs(b?.updatedAt) - toMs(a?.updatedAt));
            if (cands[0]) {
              window.__INITIAL_SITE_CONFIG_CACHE__ = cands[0];
            }
          } catch (_) {}
          refreshPricingViews();
        }
      });

      window.addEventListener('lingua-auth-change', (e) => {
        refreshAuthDependentLessonViews(e?.detail);
      });

      window.addEventListener('lp-kyat-state-changed', () => {
        refreshAuthDependentLessonViews(window.LinguaAuth?.getState?.());
      });

      window.addEventListener('linguapath-worker-ready', async () => {
        if (workerSyncedLessonsOnce || !window.LinguaContentStore?.getDataSourceStatus) return;
        const src = String((window.LinguaContentStore.getDataSourceStatus('lessons') || {}).source || '');
        if (src.indexOf('cloudflare-d1') === 0) {
          workerSyncedLessonsOnce = true;
          return;
        }
        workerSyncedLessonsOnce = true;
        await loadLessonsWorkbook().catch(() => {});
        refreshPricingViews();
      });

      window.addEventListener('popstate', () => {
        handleUrlParams();
      });

      window.addEventListener('linguapath-content-change', (e) => {
        if (e?.detail?.domain === 'lessons' && e?.detail?.sheets) {
          const incomingStampStr = String(e.detail.updatedAt || '').trim();
          const incomingMs = Date.parse(incomingStampStr);
          if (lastAppliedLessonsUpdatedMs > 0 && Number.isFinite(incomingMs) && incomingMs > 0 && incomingMs < lastAppliedLessonsUpdatedMs) {
            return;
          }
          if (Number.isFinite(incomingMs) && incomingMs > lastAppliedLessonsUpdatedMs) {
            lastAppliedLessonsUpdatedMs = incomingMs;
            lastLoadedLessonsUpdatedAt = incomingStampStr;
          } else if (incomingStampStr && !lastLoadedLessonsUpdatedAt) {
            lastLoadedLessonsUpdatedAt = incomingStampStr;
          }
          if (Array.isArray(e.detail.sheets.Lessons)) allLessons = e.detail.sheets.Lessons.map(normalizeLessonRow);
          if (Array.isArray(e.detail.sheets.Writing)) allWriting = e.detail.sheets.Writing.map(normalizeWritingRow);
          if (Array.isArray(e.detail.sheets.Vocabulary)) allVocabulary = e.detail.sheets.Vocabulary.map(normalizeVocabularyRow);
          if (Array.isArray(e.detail.sheets.Pronunciation)) allPronunciation = e.detail.sheets.Pronunciation.map(normalizePronunciationRow);
          if (Array.isArray(e.detail.sheets.Bonus)) allBonus = e.detail.sheets.Bonus.map(normalizeBonusRow);
          if (Array.isArray(e.detail.sheets.Exercises)) allExercises = e.detail.sheets.Exercises.map(normalizeExerciseRow);
          if (window.LinguaAuth && typeof window.LinguaAuth.syncValidLessonIds === 'function') {
            window.LinguaAuth.syncValidLessonIds(allLessons, {
              allowEmpty: true,
              exercises: allExercises,
              updatedAt: lastLoadedLessonsUpdatedAt || incomingStampStr
            });
          }
          refreshPricingViews();
          if (activeLesson) {
            const fresh = allLessons.find(l => isSameLessonId(l.id, activeLesson.id));
            if (fresh && isLessonVisibleForStudents(fresh)) {
              activeLesson = fresh;
              const allowVideo = applyWorkspaceVideoTabVisibility(activeLesson);
              const hasBonus = applyWorkspaceBonusTabVisibility(activeLesson);
              renderWorkspaceHeader(activeLesson);
              renderVideoSection(activeLesson);
              renderListeningSection(activeLesson);
              renderReadingSection(activeLesson);
              renderWritingSection(activeLesson);
              renderPronunciationSection(activeLesson);
              if (hasBonus) {
                renderBonusSection(activeLesson);
              }
              if (!allowVideo && activeWorkspaceTab === 'video') {
                switchWorkspaceTab('listening');
              } else if (!hasBonus && activeWorkspaceTab === 'bonus') {
                switchWorkspaceTab('speaking');
              }
            } else {
              closeLessonWorkspace(false);
            }
          }
        } else if (!e.detail || (!e.detail.sheets && e.detail.domain === 'lessons')) {
          init();
        }
      });

      window.addEventListener('pageshow', (ev) => {
        if (ev && ev.persisted) {
          refreshAuthDependentLessonViews(window.LinguaAuth?.getState?.());
        }
      });
    }

    const loadSiteCfgPromise =
      window.LinguaBackend && typeof window.LinguaBackend.loadSiteConfigFast === 'function'
        ? window.LinguaBackend.loadSiteConfigFast().catch(() => null)
        : Promise.resolve(null);
    await Promise.all([loadSiteCfgPromise, loadLessonsWorkbook()]);
    handleUrlParams();

    // Hydrate optional secondary resources (linked slide decks & mock exam counts) without blocking the lesson grid
    void loadStudentSlideDecks()
      .then(() => {
        if (activeLesson) {
          renderWorkspaceHeader(activeLesson);
        }
      })
      .catch(() => {});
    void loadCourseMockExamCounts().catch(() => {});
  }

  let mockExamsByCourseSlug = {};

  function getCourseMockExamCount(courseName) {
    const slug = courseKeySlug(courseName || '');
    if (!slug) return 0;
    return Number(mockExamsByCourseSlug[slug] || 0);
  }

  async function loadCourseMockExamCounts() {
    try {
      let data = null;
      if (window.LinguaBackend && typeof window.LinguaBackend.ensureWorkerBaseResolved === 'function') {
        await window.LinguaBackend.ensureWorkerBaseResolved(1200).catch(() => {});
      }
      if (window.LinguaBackend && typeof window.LinguaBackend.fetchApiWithFailover === 'function') {
        const attempt = await window.LinguaBackend.fetchApiWithFailover(
          '/api/mock-exams',
          { cache: 'no-store' },
          { retries: 0, timeoutMs: 9000 }
        );
        if (!attempt?.res?.ok) return;
        data = attempt?.parsed?.data || null;
      } else {
        const base =
          window.LinguaBackend && typeof window.LinguaBackend.getApiBase === 'function'
            ? String(window.LinguaBackend.getApiBase() || '').replace(/\/+$/, '')
            : '';
        const resp = await fetch(`${base}/api/mock-exams`, { cache: 'no-store' });
        if (!resp.ok) return;
        data = await resp.json().catch(() => null);
      }
      if (!data || !data.success) return;
      const nextMap = {};
      const byCourse = data.byCourse && typeof data.byCourse === 'object' ? data.byCourse : {};
      for (const [k, v] of Object.entries(byCourse)) {
        const slug = courseKeySlug(k);
        if (slug) nextMap[slug] = Math.max(Number(nextMap[slug] || 0), Number(v) || 0);
      }
      if (Array.isArray(data.courses)) {
        data.courses.forEach((c) => {
          const slug = courseKeySlug(c?.name || c?.slug || '');
          if (slug) nextMap[slug] = Number(c?.count) || 0;
        });
      }
      mockExamsByCourseSlug = nextMap;
      if (initialUrlParamsApplied) {
        renderCourseSidebar();
        const visible = getVisibleLessonsList().filter(
          (l) => courseKeySlug(getLessonCourse(l)) === courseKeySlug(activeCourseName)
        );
        renderActiveCourseHeader(visible.length);
      }
    } catch (_) {}
  }

  // Expose global controller
  window.LinguaLessons = {
    init,
    switchCourse,
    switchCategory: switchCourse,
    getAllCourses: computeCoursesList,
    getAllLessonIds: () => getVisibleLessonsList().map((l) => l.id).filter(Boolean),
    openLessonWorkspace,
    closeLessonWorkspace,
    switchWorkspaceTab,
    speakChinese,
    exportLessonsToExcel,
    importLessonsFromExcel,
    openExcelManagerModal
  };

  document.addEventListener('DOMContentLoaded', () => {
    init();

    window.addEventListener('storage', (e) => {
      if (e.key === 'linguapath_local_lesson_pricing' || e.key === 'linguapath_cms_lessons_v3') {
        init();
      }
    });
  });
})();
