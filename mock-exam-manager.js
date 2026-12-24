/**
 * Shared Course Mock Exam Manager & Submissions Grader
 * Mounted in both Teacher Portal (teacher.js) and Admin Portal (admin.js).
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

  function makeId(prefix) {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  }

  function accessPolicyLabel(policy) {
    const p = String(policy || 'any_signed_in').toLowerCase();
    if (p === 'course_buyers') return 'Full Course Buyers';
    if (p === 'lesson_buyers') return 'Lesson or Course Buyers';
    return 'Any Signed-in Student';
  }

  function writingModeLabel(mode) {
    return String(mode || 'ai_and_teacher').toLowerCase() === 'teacher_only'
      ? 'Teacher Manual Grading'
      : 'AI Auto-Grade + Teacher Override';
  }

  function questionTypeLabel(type) {
    const t = String(type || '').toLowerCase();
    if (t === 'true_false') return 'Right / Wrong';
    if (t === 'top_choice_group') return 'Top Choice Bank';
    if (t === 'mcq') return 'Multiple Choice';
    if (t === 'fill_blank') return 'Fill in Blank';
    if (t === 'pinyin_to_hanzi') return 'Pinyin to Characters';
    if (t === 'sentence_order') return 'Sentence Ordering';
    if (t === 'complete_sentence') return 'Completing Short Sentence';
    if (t === 'free_writing') return 'Free Writing';
    if (t === 'auto_short') return 'Short Answer';
    return 'Question';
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

  function formatDurationSeconds(sec) {
    const s = Math.max(0, Math.round(Number(sec) || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}m ${String(r).padStart(2, '0')}s`;
  }

  function normalizeOptionObj(raw) {
    if (raw && typeof raw === 'object') {
      return {
        text: String(raw.text ?? raw.label ?? ''),
        imageUrl: String(raw.imageUrl || '')
      };
    }
    return {
      text: String(raw || ''),
      imageUrl: ''
    };
  }

  function parseOrderItems(raw) {
    if (Array.isArray(raw)) {
      return raw.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 24);
    }
    return String(raw || '')
      .split(/[\/／|\r\n]+/)
      .map((x) => x.trim())
      .filter(Boolean)
      .slice(0, 24);
  }

  function createEmptySubQuestion(sectionKey) {
    if (sectionKey === 'listening') {
      return {
        id: makeId('sub_l'),
        prompt: '',
        promptImageUrl: '',
        promptPinyin: '',
        audioUrl: '',
        ttsText: '',
        maxReplays: 2,
        transcript: '',
        correctOptionIndex: 0,
        points: 2,
        explanation: ''
      };
    }
    return {
      id: makeId('sub_r'),
      passage: '',
      prompt: '',
      promptImageUrl: '',
      correctOptionIndex: 0,
      points: 2,
      explanation: ''
    };
  }

  function createEmptyQuestion(sectionKey, typeOverride) {
    if (sectionKey === 'listening' || sectionKey === 'reading') {
      const type = String(typeOverride || 'mcq').toLowerCase();
      if (type === 'top_choice_group') {
        return {
          id: makeId(sectionKey === 'listening' ? 'grp_l' : 'grp_r'),
          section: sectionKey,
          type: 'top_choice_group',
          title: '',
          instructions: 'Choose the matching option (A, B, C...) from the bank above for each question.',
          topChoices: [
            { text: '', imageUrl: '' },
            { text: '', imageUrl: '' },
            { text: '', imageUrl: '' },
            { text: '', imageUrl: '' }
          ],
          subQuestions: [createEmptySubQuestion(sectionKey), createEmptySubQuestion(sectionKey)]
        };
      }
      if (type === 'true_false') {
        const base = {
          id: makeId(sectionKey === 'listening' ? 'q_l' : 'q_r'),
          section: sectionKey,
          type: 'true_false',
          prompt: '',
          promptImageUrl: '',
          options: [
            { text: 'Right (✓)', imageUrl: '' },
            { text: 'Wrong (✗)', imageUrl: '' }
          ],
          correctOptionIndex: 0,
          points: 2,
          explanation: ''
        };
        if (sectionKey === 'listening') {
          return { ...base, promptPinyin: '', audioUrl: '', ttsText: '', maxReplays: 2, transcript: '' };
        }
        return { ...base, passage: '', acceptedAnswers: [] };
      }
      if (sectionKey === 'reading' && type === 'fill_blank') {
        return {
          id: makeId('q_r'),
          section: 'reading',
          type: 'fill_blank',
          passage: '',
          prompt: '',
          promptImageUrl: '',
          options: [],
          correctOptionIndex: 0,
          acceptedAnswers: [],
          points: 2,
          explanation: ''
        };
      }
      const mcqBase = {
        id: makeId(sectionKey === 'listening' ? 'q_l' : 'q_r'),
        section: sectionKey,
        type: 'mcq',
        prompt: '',
        promptImageUrl: '',
        options: [
          { text: '', imageUrl: '' },
          { text: '', imageUrl: '' },
          { text: '', imageUrl: '' },
          { text: '', imageUrl: '' }
        ],
        correctOptionIndex: 0,
        points: 2,
        explanation: ''
      };
      if (sectionKey === 'listening') {
        return { ...mcqBase, promptPinyin: '', audioUrl: '', ttsText: '', maxReplays: 2, transcript: '' };
      }
      return { ...mcqBase, passage: '', acceptedAnswers: [] };
    }

    // Writing section
    const wType = String(typeOverride || 'pinyin_to_hanzi').toLowerCase();
    if (wType === 'sentence_order') {
      return {
        id: makeId('q_w'),
        section: 'writing',
        type: 'sentence_order',
        prompt: 'Arrange the words into a correct Mandarin sentence.',
        promptImageUrl: '',
        orderItems: [],
        orderItemsRaw: '',
        targetPinyin: '',
        gradingMode: 'auto_only',
        referenceHint: '',
        acceptedAnswers: [],
        rubric: '',
        minChars: 0,
        maxChars: 240,
        points: 4,
        explanation: ''
      };
    }
    if (wType === 'complete_sentence') {
      return {
        id: makeId('q_w'),
        section: 'writing',
        type: 'complete_sentence',
        prompt: '',
        promptImageUrl: '',
        orderItems: [],
        targetPinyin: '',
        gradingMode: 'auto_or_ai',
        referenceHint: '',
        acceptedAnswers: [],
        rubric: '',
        minChars: 0,
        maxChars: 300,
        points: 4,
        explanation: ''
      };
    }
    if (wType === 'free_writing') {
      return {
        id: makeId('q_w'),
        section: 'writing',
        type: 'free_writing',
        prompt: '',
        promptImageUrl: '',
        orderItems: [],
        targetPinyin: '',
        gradingMode: 'ai_or_teacher',
        referenceHint: '',
        acceptedAnswers: [],
        rubric: '',
        minChars: 20,
        maxChars: 800,
        points: 10,
        explanation: ''
      };
    }
    return {
      id: makeId('q_w'),
      section: 'writing',
      type: wType === 'auto_short' ? 'auto_short' : 'pinyin_to_hanzi',
      prompt: '',
      promptImageUrl: '',
      orderItems: [],
      targetPinyin: '',
      gradingMode: 'auto_only',
      referenceHint: '',
      acceptedAnswers: [],
      rubric: '',
      minChars: 0,
      maxChars: 240,
      points: 3,
      explanation: ''
    };
  }

  function hydrateDraftQuestionForEditor(q, secKey) {
    const copy = q && typeof q === 'object' ? JSON.parse(JSON.stringify(q)) : createEmptyQuestion(secKey);
    if (copy.type === 'top_choice_group') {
      copy.topChoices = (Array.isArray(copy.topChoices) ? copy.topChoices : [{}, {}, {}, {}]).map(normalizeOptionObj);
      while (copy.topChoices.length < 2) copy.topChoices.push({ text: '', imageUrl: '' });
      copy.subQuestions = (Array.isArray(copy.subQuestions) && copy.subQuestions.length > 0 ? copy.subQuestions : [createEmptySubQuestion(secKey)]).map((sub) => ({
        ...createEmptySubQuestion(secKey),
        ...sub
      }));
    } else if (secKey === 'listening' || secKey === 'reading') {
      if (copy.type === 'true_false') {
        copy.options = [
          { text: 'Right (✓)', imageUrl: '' },
          { text: 'Wrong (✗)', imageUrl: '' }
        ];
      } else if (copy.type !== 'fill_blank') {
        copy.options = (Array.isArray(copy.options) ? copy.options : ['', '', '', '']).map(normalizeOptionObj);
        while (copy.options.length < 2) copy.options.push({ text: '', imageUrl: '' });
      }
      copy.promptImageUrl = String(copy.promptImageUrl || '');
    } else {
      copy.promptImageUrl = String(copy.promptImageUrl || '');
      copy.targetPinyin = String(copy.targetPinyin || '');
      copy.orderItems = parseOrderItems(copy.orderItems);
      copy.orderItemsRaw = copy.orderItems.join(' / ');
      copy.gradingMode = String(copy.gradingMode || (copy.type === 'complete_sentence' ? 'auto_or_ai' : 'auto_only'));
    }
    return copy;
  }

  function createBlankExam(defaultCourse) {
    return {
      id: '',
      title: '',
      course: defaultCourse || 'HSK 2',
      description: '',
      instructions: 'Complete Listening, Reading, and Writing within the time limit. Your grade will be revealed once you submit or when time runs out.',
      durationMinutes: 45,
      passScorePercent: 60,
      showInLessonPage: false,
      accessPolicy: 'any_signed_in',
      writingGradingMode: 'ai_and_teacher',
      sections: {
        listening: {
          title: 'Listening',
          instructions: 'Listen carefully to each recording and choose the best answer.',
          audioUrl: '',
          questions: [createEmptyQuestion('listening', 'mcq')]
        },
        reading: {
          title: 'Reading',
          instructions: 'Read each passage, picture, or statement carefully and answer the questions.',
          questions: [createEmptyQuestion('reading', 'mcq')]
        },
        writing: {
          title: 'Writing',
          instructions: 'Complete each writing task accurately in Mandarin Chinese.',
          questions: [
            createEmptyQuestion('writing', 'pinyin_to_hanzi'),
            createEmptyQuestion('writing', 'sentence_order'),
            createEmptyQuestion('writing', 'complete_sentence')
          ]
        }
      }
    };
  }

  function cloneExam(exam) {
    const c = JSON.parse(JSON.stringify(exam));
    if (c && c.sections) {
      ['listening', 'reading', 'writing'].forEach((k) => {
        if (!c.sections[k]) c.sections[k] = { title: k, instructions: '', questions: [] };
        if (k === 'listening') {
          c.sections[k].audioUrl = String(c.sections[k].audioUrl || '');
        }
        c.sections[k].questions = (Array.isArray(c.sections[k].questions) ? c.sections[k].questions : []).map((q) =>
          hydrateDraftQuestionForEditor(q, k)
        );
      });
    }
    return c;
  }

  function computeDraftTotals(draft) {
    const calc = (arr) => {
      let pts = 0;
      let count = 0;
      for (const q of Array.isArray(arr) ? arr : []) {
        if (q && q.type === 'top_choice_group' && Array.isArray(q.subQuestions)) {
          count += q.subQuestions.length;
          for (const sub of q.subQuestions) pts += Number(sub?.points) || 0;
        } else {
          count += 1;
          pts += Number(q?.points) || 0;
        }
      }
      return { pts: Math.round(pts * 10) / 10, count };
    };
    const l = calc(draft?.sections?.listening?.questions);
    const r = calc(draft?.sections?.reading?.questions);
    const w = calc(draft?.sections?.writing?.questions);
    return {
      listeningCount: l.count,
      readingCount: r.count,
      writingCount: w.count,
      totalCount: l.count + r.count + w.count,
      listeningPoints: l.pts,
      readingPoints: r.pts,
      writingPoints: w.pts,
      totalPoints: Math.round((l.pts + r.pts + w.pts) * 10) / 10
    };
  }

  function speakPreviewMandarin(text) {
    const clean = String(text || '').trim();
    if (!clean) return;
    if (window.LinguaAudioEngine && typeof window.LinguaAudioEngine.speakChinese === 'function') {
      window.LinguaAudioEngine.speakChinese(clean);
      return;
    }
    if (typeof window.speechSynthesis !== 'undefined') {
      try {
        window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(clean);
        u.lang = 'zh-CN';
        u.rate = 0.92;
        window.speechSynthesis.speak(u);
      } catch (_) {}
    }
  }

  const MOCK_EXAMS_CACHE_KEY = 'linguapath_teacher_mock_exams_cache_v1';
  const MOCK_EXAMS_CACHE_TTL_MS = 60000;

  function readMockExamsCache() {
    try {
      const raw = localStorage.getItem(MOCK_EXAMS_CACHE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.exams)) return null;
      return parsed;
    } catch (_) {
      return null;
    }
  }

  function writeMockExamsCache(payload) {
    try {
      localStorage.setItem(
        MOCK_EXAMS_CACHE_KEY,
        JSON.stringify({
          exams: Array.isArray(payload.exams) ? payload.exams : [],
          availableCourses: Array.isArray(payload.availableCourses) ? payload.availableCourses : ['HSK 2'],
          pendingGradingTotal: Number(payload.pendingGradingTotal) || 0,
          fetchedAt: Number(payload.fetchedAt) || Date.now()
        })
      );
    } catch (_) {}
  }

  function createManager(options) {
    const opts = options || {};
    const initialCache = readMockExamsCache();
    const state = {
      container: null,
      view: 'papers', // 'papers' | 'editor' | 'submissions' | 'grade_attempt'
      exams: initialCache ? initialCache.exams : [],
      attempts: [],
      availableCourses: initialCache && Array.isArray(initialCache.availableCourses) && initialCache.availableCourses.length > 0
        ? initialCache.availableCourses
        : ['HSK 2'],
      loading: false,
      refreshing: false,
      fetchedAt: initialCache ? Number(initialCache.fetchedAt) || 0 : 0,
      loadingAttempts: false,
      saving: false,
      aiGrading: false,
      uploadingKey: '',
      uploadProgressText: '',
      error: '',
      notice: '',
      search: '',
      courseFilter: 'all',
      visibilityFilter: 'all',
      subExamFilter: 'all',
      subStatusFilter: 'all',
      subSearch: '',
      draft: null,
      editorSection: 'listening',
      confirmDeleteId: '',
      activeAttempt: null,
      gradeDrafts: {},
      summaryNoteDraft: ''
    };

    function persistCurrentExamsCache() {
      const pendingTotal = state.exams.reduce((a, ex) => a + (Number(ex.pendingGradingCount) || 0), 0);
      writeMockExamsCache({
        exams: state.exams,
        availableCourses: state.availableCourses,
        pendingGradingTotal: pendingTotal,
        fetchedAt: state.fetchedAt || Date.now()
      });
    }

    function resolveApiBase() {
      const fromOpt =
        typeof opts.getApiBase === 'function' ? String(opts.getApiBase() || '').trim().replace(/\/+$/, '') : '';
      if (fromOpt) return fromOpt;
      if (window.LinguaBackend && typeof window.LinguaBackend.getApiBase === 'function') {
        return String(window.LinguaBackend.getApiBase() || '').trim().replace(/\/+$/, '');
      }
      return '';
    }

    function getApiUrl(path) {
      const raw = String(path || '').trim();
      if (!raw) return '';
      if (/^https?:\/\//i.test(raw)) return raw;
      const rel = raw.charAt(0) === '/' ? raw : `/${raw}`;
      const base = resolveApiBase();
      return base ? `${base}${rel}` : rel;
    }

    function resolveMediaUrl(raw) {
      const s = String(raw || '').trim();
      if (!s) return '';
      if (/^(https?:\/\/|data:|blob:)/i.test(s)) return s;
      if (window.LinguaBackend && typeof window.LinguaBackend.assetUrl === 'function') {
        return window.LinguaBackend.assetUrl(s);
      }
      return getApiUrl(s);
    }

    async function getHeaders(withJson) {
      const base = typeof opts.getAuthHeaders === 'function' ? (await opts.getAuthHeaders()) || {} : {};
      const out = { ...base };
      if (withJson) out['Content-Type'] = 'application/json';
      return out;
    }

    function isAdminRole() {
      return typeof opts.isAdmin === 'function' ? Boolean(opts.isAdmin()) : Boolean(opts.isAdmin);
    }

    function canPerm(action) {
      if (!isAdminRole()) return true;
      if (typeof opts.can === 'function') return Boolean(opts.can(action));
      return true;
    }

    function notify(msg, isError) {
      state.notice = isError ? '' : msg;
      state.error = isError ? msg : '';
      if (typeof opts.showToast === 'function' && msg) {
        opts.showToast(msg, isError ? 'error' : 'success');
      }
    }

    async function rawApiRequest(path, merged) {
      const backend = window.LinguaBackend;
      if (backend && typeof backend.ensureWorkerBaseResolved === 'function') {
        await backend.ensureWorkerBaseResolved(1200).catch(() => {});
      }
      if (backend && typeof backend.fetchApiWithFailover === 'function') {
        const attempt = await backend.fetchApiWithFailover(path, merged, {
          retries: 0,
          timeoutMs: 25000
        });
        let resp = attempt?.res;
        let data = attempt?.parsed?.data && typeof attempt.parsed.data === 'object' ? attempt.parsed.data : {};
        const isStatic =
          typeof backend.isStaticGithubHost === 'function' && backend.isStaticGithubHost();
        if (resp && resp.status === 404 && attempt?.base && !isStatic) {
          const localResp = await fetch(path, merged);
          const localData = await localResp.json().catch(() => ({}));
          if (localResp.status !== 404) {
            resp = localResp;
            data = localData && typeof localData === 'object' ? localData : {};
          }
        }
        return { resp, data, parsedError: attempt?.parsed?.error || '' };
      }
      const resp = await fetch(getApiUrl(path), merged);
      const data = await resp.json().catch(() => ({}));
      return { resp, data, parsedError: '' };
    }

    async function apiFetch(path, fetchOpts) {
      const incoming = fetchOpts || {};
      const hasBody = incoming.body !== undefined && !(incoming.body instanceof FormData);
      const authHeaders = await getHeaders(hasBody);
      const merged = {
        ...incoming,
        headers: {
          ...authHeaders,
          ...(incoming.headers || {})
        }
      };
      const { resp, data, parsedError } = await rawApiRequest(path, merged);
      if (!resp || !resp.ok || data.success === false) {
        const statusNum = resp ? resp.status : 0;
        throw new Error(data.error || parsedError || `Request failed (${statusNum || 'network'})`);
      }
      return data;
    }

    async function uploadMediaChunked(file) {
      const hdrsJson = await getHeaders(true);
      const hdrsRaw = await getHeaders(false);
      let prefix = '/api/teacher/upload-media';
      let initRes = await rawApiRequest(`${prefix}/init`, {
        method: 'POST',
        headers: hdrsJson,
        body: JSON.stringify({
          filename: file.name,
          size: file.size,
          mimeType: file.type || 'application/octet-stream'
        })
      });
      if (initRes.resp && initRes.resp.status === 404 && isAdminRole()) {
        prefix = '/api/admin/upload-media';
        initRes = await rawApiRequest(`${prefix}/init`, {
          method: 'POST',
          headers: hdrsJson,
          body: JSON.stringify({
            filename: file.name,
            size: file.size,
            mimeType: file.type || 'application/octet-stream'
          })
        });
      }
      if (!initRes.resp || !initRes.resp.ok || !initRes.data?.success || !initRes.data?.mediaId) {
        throw new Error(initRes.data?.error || initRes.parsedError || 'Could not start large audio upload.');
      }
      const { mediaId, chunkSize, chunkCount } = initRes.data;
      const effChunkSize = Math.max(256 * 1024, Number(chunkSize) || 4 * 1024 * 1024);
      const totalParts = Math.max(1, Number(chunkCount) || Math.ceil(file.size / effChunkSize));
      try {
        for (let idx = 0; idx < totalParts; idx++) {
          const start = idx * effChunkSize;
          const end = Math.min(file.size, start + effChunkSize);
          const slice = file.slice(start, end);
          const pct = Math.min(99, Math.round((idx / totalParts) * 100));
          state.uploadProgressText = `Uploading ${pct}%...`;
          render();
          const partRes = await rawApiRequest(
            `${prefix}/chunk?mediaId=${encodeURIComponent(mediaId)}&index=${idx}`,
            {
              method: 'PUT',
              headers: { ...hdrsRaw, 'Content-Type': 'application/octet-stream' },
              body: slice
            }
          );
          if (!partRes.resp || !partRes.resp.ok || partRes.data?.success === false) {
            throw new Error(partRes.data?.error || partRes.parsedError || `Chunk ${idx + 1}/${totalParts} failed.`);
          }
        }
        state.uploadProgressText = 'Finalizing audio...';
        render();
        const doneRes = await rawApiRequest(`${prefix}/complete`, {
          method: 'POST',
          headers: hdrsJson,
          body: JSON.stringify({ mediaId })
        });
        if (!doneRes.resp || !doneRes.resp.ok || !doneRes.data?.success || !doneRes.data?.url) {
          throw new Error(doneRes.data?.error || doneRes.parsedError || 'Could not finalize audio upload.');
        }
        return doneRes.data.url;
      } catch (chunkErr) {
        rawApiRequest(`${prefix}/abort?mediaId=${encodeURIComponent(mediaId)}`, {
          method: 'POST',
          headers: hdrsJson,
          body: JSON.stringify({ mediaId })
        }).catch(() => {});
        throw chunkErr;
      }
    }

    async function uploadMediaFile(file, uploadKey) {
      if (!file) return null;
      state.uploadingKey = uploadKey || 'media';
      state.uploadProgressText = 'Uploading...';
      render();
      try {
        if (file.size > 6 * 1024 * 1024) {
          try {
            return await uploadMediaChunked(file);
          } catch (chunkErr) {
            if (file.size > 20 * 1024 * 1024) throw chunkErr;
          }
        }
        const buildForm = () => {
          const fd = new FormData();
          fd.append('file', file);
          return fd;
        };
        const hdrs = await getHeaders(false);
        let { resp, data, parsedError } = await rawApiRequest('/api/teacher/upload-media', {
          method: 'POST',
          headers: hdrs,
          body: buildForm()
        });
        if (resp && resp.status === 404 && isAdminRole()) {
          ({ resp, data, parsedError } = await rawApiRequest('/api/admin/upload-media', {
            method: 'POST',
            headers: hdrs,
            body: buildForm()
          }));
        }
        if (!resp || !resp.ok || !data.success || !data.url) {
          throw new Error(data.error || parsedError || 'Media upload failed.');
        }
        return data.url;
      } finally {
        state.uploadingKey = '';
        state.uploadProgressText = '';
      }
    }

    function mergeCourses(serverCourses) {
      const list = [];
      const seen = new Set();
      const add = (c) => {
        const s = String(c || '').trim();
        const k = s.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '');
        if (!s || !k || seen.has(k)) return;
        seen.add(k);
        list.push(s);
      };
      const localCourses = typeof opts.getAvailableCourses === 'function' ? opts.getAvailableCourses() || [] : [];
      localCourses.forEach(add);
      (Array.isArray(serverCourses) ? serverCourses : []).forEach(add);
      (state.exams || []).forEach((ex) => add(ex.course));
      if (list.length === 0) add('HSK 2');
      state.availableCourses = list;
    }

    async function loadExams(silent, force) {
      const isForced = Boolean(force);
      const hasExisting = state.exams.length > 0;
      if (!isForced && hasExisting && state.fetchedAt > 0 && Date.now() - state.fetchedAt < MOCK_EXAMS_CACHE_TTL_MS) {
        if (typeof opts.onCountChange === 'function') {
          const pendingTotal = state.exams.reduce((a, ex) => a + (Number(ex.pendingGradingCount) || 0), 0);
          opts.onCountChange(state.exams.length, pendingTotal);
        }
        return;
      }
      if (!silent) {
        if (hasExisting) {
          state.refreshing = true;
          state.error = '';
        } else {
          state.loading = true;
          state.error = '';
        }
        render();
      } else if (hasExisting) {
        state.refreshing = true;
      }
      try {
        const data = await apiFetch('/api/teacher/mock-exams', { method: 'GET' });
        state.exams = Array.isArray(data.exams) ? data.exams : [];
        mergeCourses(data.availableCourses);
        state.fetchedAt = Date.now();
        const pendingTotal =
          data.pendingGradingTotal !== undefined
            ? Number(data.pendingGradingTotal) || 0
            : state.exams.reduce((a, ex) => a + (Number(ex.pendingGradingCount) || 0), 0);
        writeMockExamsCache({
          exams: state.exams,
          availableCourses: state.availableCourses,
          pendingGradingTotal: pendingTotal,
          fetchedAt: state.fetchedAt
        });
        if (typeof opts.onCountChange === 'function') {
          opts.onCountChange(state.exams.length, pendingTotal);
        }
      } catch (err) {
        state.error = hasExisting
          ? `${err.message || 'Could not refresh mock exams.'} Showing last saved data.`
          : err.message || 'Could not load mock exams.';
      } finally {
        state.loading = false;
        state.refreshing = false;
        render();
      }
    }

    async function loadAttempts(examIdFilter) {
      state.loadingAttempts = true;
      state.error = '';
      render();
      try {
        const qs = examIdFilter && examIdFilter !== 'all' ? `?examId=${encodeURIComponent(examIdFilter)}` : '';
        const data = await apiFetch(`/api/teacher/mock-exam-attempts${qs}`, { method: 'GET' });
        state.attempts = Array.isArray(data.attempts) ? data.attempts : [];
      } catch (err) {
        state.error = err.message || 'Could not load student submissions.';
      } finally {
        state.loadingAttempts = false;
        render();
      }
    }

    async function toggleShowInLessonPage(exam) {
      if (!canPerm('edit')) {
        notify('You do not have permission to edit mock exams.', true);
        render();
        return;
      }
      if (!exam || !exam.id) return;
      const nextVal = !exam.showInLessonPage;
      exam.showInLessonPage = nextVal;
      render();
      try {
        const data = await apiFetch(`/api/teacher/mock-exams/${encodeURIComponent(exam.id)}`, {
          method: 'PUT',
          body: JSON.stringify({ showInLessonPage: nextVal })
        });
        const idx = state.exams.findIndex((e) => e.id === exam.id);
        if (idx >= 0 && data.exam) {
          state.exams[idx] = { ...state.exams[idx], ...data.exam };
        }
        state.fetchedAt = Date.now();
        persistCurrentExamsCache();
        notify(
          nextVal
            ? `"${exam.title}" is now visible on the Lessons page.`
            : `"${exam.title}" is now hidden from the Lessons page.`,
          false
        );
      } catch (err) {
        exam.showInLessonPage = !nextVal;
        notify(err.message || 'Failed to update visibility.', true);
      }
      render();
    }

    async function deleteExam(examId) {
      if (!canPerm('delete')) {
        notify('You do not have permission to delete mock exams.', true);
        return;
      }
      if (!examId) return;
      state.saving = true;
      render();
      try {
        await apiFetch(`/api/teacher/mock-exams/${encodeURIComponent(examId)}`, { method: 'DELETE' });
        state.exams = state.exams.filter((e) => e.id !== examId);
        state.confirmDeleteId = '';
        state.fetchedAt = Date.now();
        persistCurrentExamsCache();
        if (typeof opts.onCountChange === 'function') {
          opts.onCountChange(state.exams.length);
        }
        notify('Mock exam deleted.', false);
      } catch (err) {
        notify(err.message || 'Could not delete mock exam.', true);
      } finally {
        state.saving = false;
        render();
      }
    }

    function openNewExamEditor() {
      if (!canPerm('create')) {
        notify('You do not have permission to create mock exams.', true);
        return;
      }
      state.error = '';
      state.notice = '';
      state.draft = createBlankExam(state.availableCourses[0] || 'HSK 2');
      state.editorSection = 'listening';
      state.view = 'editor';
      render();
    }

    function openEditExam(exam) {
      if (!canPerm('edit')) {
        notify('You do not have permission to edit mock exams.', true);
        return;
      }
      state.error = '';
      state.notice = '';
      state.draft = cloneExam(exam);
      if (!state.draft.sections) {
        state.draft.sections = createBlankExam(exam.course).sections;
      }
      state.editorSection = 'listening';
      state.view = 'editor';
      render();
    }

    async function saveDraftExam() {
      if (!state.draft) return;
      const title = String(state.draft.title || '').trim();
      if (!title) {
        notify('Please enter an exam title before saving.', true);
        render();
        return;
      }
      const totals = computeDraftTotals(state.draft);
      if (totals.totalCount === 0) {
        notify('Add at least one question in Listening, Reading, or Writing before saving.', true);
        render();
        return;
      }

      // Sync sentence_order raw text into orderItems before sending
      const payload = JSON.parse(JSON.stringify(state.draft));
      (payload.sections?.writing?.questions || []).forEach((wq) => {
        if (wq.type === 'sentence_order' && typeof wq.orderItemsRaw === 'string') {
          wq.orderItems = parseOrderItems(wq.orderItemsRaw);
          delete wq.orderItemsRaw;
        }
      });

      state.saving = true;
      state.error = '';
      render();
      try {
        const isUpdate = Boolean(payload.id);
        const endpoint = isUpdate
          ? `/api/teacher/mock-exams/${encodeURIComponent(payload.id)}`
          : '/api/teacher/mock-exams';
        const data = await apiFetch(endpoint, {
          method: isUpdate ? 'PUT' : 'POST',
          body: JSON.stringify(payload)
        });
        if (data.exam) {
          if (isUpdate) {
            const idx = state.exams.findIndex((e) => e.id === data.exam.id);
            if (idx >= 0) state.exams[idx] = { ...state.exams[idx], ...data.exam };
            else state.exams.unshift(data.exam);
          } else {
            state.exams.unshift({ ...data.exam, attemptCount: 0, pendingGradingCount: 0 });
          }
          mergeCourses([data.exam.course]);
        }
        state.fetchedAt = Date.now();
        persistCurrentExamsCache();
        if (typeof opts.onCountChange === 'function') {
          opts.onCountChange(state.exams.length);
        }
        state.view = 'papers';
        state.draft = null;
        notify(isUpdate ? 'Mock exam saved.' : 'Mock exam created.', false);
      } catch (err) {
        notify(err.message || 'Failed to save mock exam.', true);
      } finally {
        state.saving = false;
        render();
      }
    }

    function openAttemptGrader(attempt) {
      state.activeAttempt = JSON.parse(JSON.stringify(attempt));
      state.gradeDrafts = {};
      (state.activeAttempt?.grading?.items || []).forEach((item) => {
        state.gradeDrafts[item.questionId] = {
          score: item.score,
          teacherFeedback: item.teacherFeedback || ''
        };
      });
      state.summaryNoteDraft = state.activeAttempt?.grading?.teacherSummaryNote || '';
      state.error = '';
      state.notice = '';
      state.view = 'grade_attempt';
      render();
    }

    async function saveManualGrades() {
      if (!canPerm('gradeAttempts')) {
        notify('You do not have permission to grade mock exam attempts.', true);
        return;
      }
      if (!state.activeAttempt) return;
      state.saving = true;
      state.error = '';
      render();
      try {
        const data = await apiFetch(
          `/api/teacher/mock-exam-attempts/${encodeURIComponent(state.activeAttempt.id)}/grade`,
          {
            method: 'PUT',
            body: JSON.stringify({
              questionGrades: state.gradeDrafts,
              teacherSummaryNote: state.summaryNoteDraft
            })
          }
        );
        if (data.attempt) {
          state.activeAttempt = data.attempt;
          const idx = state.attempts.findIndex((a) => a.id === data.attempt.id);
          if (idx >= 0) state.attempts[idx] = data.attempt;
          openAttemptGrader(data.attempt);
        }
        notify('Student grades & feedback saved.', false);
        void loadExams(true, true);
      } catch (err) {
        notify(err.message || 'Failed to save grades.', true);
      } finally {
        state.saving = false;
        render();
      }
    }

    async function triggerAiGradeForAttempt() {
      if (!canPerm('gradeAttempts')) {
        notify('You do not have permission to grade mock exam attempts.', true);
        return;
      }
      if (!state.activeAttempt) return;
      state.aiGrading = true;
      state.error = '';
      render();
      try {
        const data = await apiFetch(
          `/api/teacher/mock-exam-attempts/${encodeURIComponent(state.activeAttempt.id)}/ai-grade`,
          { method: 'POST' }
        );
        if (data.attempt) {
          const idx = state.attempts.findIndex((a) => a.id === data.attempt.id);
          if (idx >= 0) state.attempts[idx] = data.attempt;
          openAttemptGrader(data.attempt);
        }
        notify('AI grading completed for open writing answers. Review or adjust any score below.', false);
        void loadExams(true, true);
      } catch (err) {
        notify(err.message || 'AI grading could not run.', true);
      } finally {
        state.aiGrading = false;
        render();
      }
    }

    function renderHeaderBar() {
      const pendingTotal = state.exams.reduce((a, ex) => a + (Number(ex.pendingGradingCount) || 0), 0);
      return `
        <div class="mem-top-bar">
          <div>
            <h2 class="mem-title">Course Mock Exams</h2>
            <p class="mem-subtitle">Create timed Listening, Reading &amp; Writing exam papers with text or uploaded image choices and control Lesson page visibility.</p>
          </div>
          <div class="mem-top-actions">
            <div class="mem-seg-tabs" role="tablist">
              <button type="button" class="mem-seg-btn ${state.view === 'papers' || state.view === 'editor' ? 'is-active' : ''}" data-mem-view="papers">
                Exam Papers <span class="mem-tabular">(${state.exams.length})</span>
              </button>
              <button type="button" class="mem-seg-btn ${state.view === 'submissions' || state.view === 'grade_attempt' ? 'is-active' : ''}" data-mem-view="submissions">
                Submissions ${pendingTotal > 0 ? `<span class="mem-pending-dot mem-tabular">${pendingTotal} pending</span>` : ''}
              </button>
            </div>
            ${
              state.refreshing
                ? `<span class="mem-refresh-badge" role="status" aria-live="polite">Refreshing…</span>`
                : `<button type="button" class="mem-btn mem-btn-secondary" id="memBtnRefresh">Refresh</button>`
            }
            ${canPerm('create') ? `<button type="button" class="mem-btn mem-btn-primary" id="memBtnCreate">+ Create Mock Exam</button>` : ''}
          </div>
        </div>
        ${state.error ? `<div class="mem-alert mem-alert-error" role="alert">${escapeHTML(state.error)}</div>` : ''}
        ${state.notice ? `<div class="mem-alert mem-alert-success" role="status">${escapeHTML(state.notice)}</div>` : ''}
      `;
    }

    function renderPapersView() {
      const totalExams = state.exams.length;
      const shownCount = state.exams.filter((e) => e.showInLessonPage).length;
      const totalSub = state.exams.reduce((a, e) => a + (Number(e.attemptCount) || 0), 0);
      const pendingSub = state.exams.reduce((a, e) => a + (Number(e.pendingGradingCount) || 0), 0);

      const qSearch = String(state.search || '').trim().toLowerCase();
      const filtered = state.exams.filter((ex) => {
        if (state.courseFilter !== 'all' && ex.course !== state.courseFilter) return false;
        if (state.visibilityFilter === 'shown' && !ex.showInLessonPage) return false;
        if (state.visibilityFilter === 'hidden' && ex.showInLessonPage) return false;
        if (qSearch) {
          const hay = `${ex.title} ${ex.course} ${ex.description} ${ex.createdByName}`.toLowerCase();
          if (!hay.includes(qSearch)) return false;
        }
        return true;
      });

      const courseOptions = Array.from(new Set([...state.availableCourses, ...state.exams.map((e) => e.course)]));

      return `
        <div class="mem-kpi-grid">
          <div class="mem-kpi-card">
            <div class="mem-kpi-label">Total Mock Papers</div>
            <div class="mem-kpi-value mem-tabular">${totalExams}</div>
          </div>
          <div class="mem-kpi-card">
            <div class="mem-kpi-label">Shown on Lessons Page</div>
            <div class="mem-kpi-value mem-tabular">${shownCount}</div>
          </div>
          <div class="mem-kpi-card">
            <div class="mem-kpi-label">Student Submissions</div>
            <div class="mem-kpi-value mem-tabular">${totalSub}</div>
          </div>
          <div class="mem-kpi-card">
            <div class="mem-kpi-label">Needs Teacher Grading</div>
            <div class="mem-kpi-value mem-tabular ${pendingSub > 0 ? 'is-amber' : ''}">${pendingSub}</div>
          </div>
        </div>

        <div class="mem-filter-bar">
          <input type="search" id="memSearchInput" class="mem-input mem-search" placeholder="Search mock exam title or course..." value="${escapeHTML(state.search)}">
          <select id="memCourseFilter" class="mem-select" aria-label="Filter by course">
            <option value="all">All Courses</option>
            ${courseOptions.map((c) => `<option value="${escapeHTML(c)}" ${state.courseFilter === c ? 'selected' : ''}>${escapeHTML(c)}</option>`).join('')}
          </select>
          <select id="memVisFilter" class="mem-select" aria-label="Filter by visibility">
            <option value="all" ${state.visibilityFilter === 'all' ? 'selected' : ''}>All Visibility</option>
            <option value="shown" ${state.visibilityFilter === 'shown' ? 'selected' : ''}>Shown on Lessons Page</option>
            <option value="hidden" ${state.visibilityFilter === 'hidden' ? 'selected' : ''}>Hidden Drafts</option>
          </select>
        </div>

        ${
          state.loading
            ? `<div class="mem-empty">Loading mock exams...</div>`
            : filtered.length === 0
            ? `<div class="mem-empty">
                 <div class="mem-empty-title">${totalExams === 0 ? 'No mock exam papers yet' : 'No matching mock exams'}</div>
                 <p>${
                   totalExams === 0
                     ? 'Create your first course mock exam with Listening, Reading, and Writing sections, then toggle "Show in Lesson Page" when ready for students.'
                     : 'Try adjusting your search or course filter.'
                 }</p>
                 ${totalExams === 0 && canPerm('create') ? `<button type="button" class="mem-btn mem-btn-primary" id="memEmptyCreateBtn">+ Create First Mock Exam</button>` : ''}
               </div>`
            : `<div class="mem-paper-list">
                ${filtered
                  .map((ex) => {
                    const qc = ex.questionCounts || { listening: 0, reading: 0, writing: 0, total: 0 };
                    const isDeleting = state.confirmDeleteId === ex.id;
                    const allowEdit = canPerm('edit');
                    const allowDelete = canPerm('delete');
                    return `
                      <article class="mem-paper-card">
                        <div class="mem-paper-main">
                          <div class="mem-paper-eyebrow">
                            <strong>${escapeHTML(ex.course)}</strong>
                            <span>·</span>
                            <span class="mem-tabular">${ex.durationMinutes} min</span>
                            <span>·</span>
                            <span class="mem-tabular">${ex.totalPoints} pts</span>
                            <span>·</span>
                            <span class="mem-tabular">Pass ${ex.passScorePercent}%</span>
                          </div>
                          <h3 class="mem-paper-title">${escapeHTML(ex.title)}</h3>
                          ${ex.description ? `<p class="mem-paper-desc">${escapeHTML(ex.description)}</p>` : ''}
                          <div class="mem-paper-meta mem-tabular">
                            <span>Listening: ${qc.listening}${ex.sections?.listening?.audioUrl ? ' (Full Track)' : ''}</span>
                            <span>·</span>
                            <span>Reading: ${qc.reading}</span>
                            <span>·</span>
                            <span>Writing: ${qc.writing}</span>
                            <span>·</span>
                            <span>Access: ${escapeHTML(accessPolicyLabel(ex.accessPolicy))}</span>
                            <span>·</span>
                            <span>Writing Grade: ${escapeHTML(writingModeLabel(ex.writingGradingMode))}</span>
                          </div>
                        </div>
                        <div class="mem-paper-side">
                          <label class="mem-toggle-row" title="Only when enabled will this exam appear on the Lessons page for students">
                            <input type="checkbox" class="mem-toggle-input" data-toggle-show="${escapeHTML(ex.id)}" ${ex.showInLessonPage ? 'checked' : ''} ${allowEdit ? '' : 'disabled'}>
                            <span class="mem-toggle-track"></span>
                            <span class="mem-toggle-label">${ex.showInLessonPage ? 'Shown in Lesson Page' : 'Hidden Draft'}</span>
                          </label>
                          <div class="mem-paper-actions">
                            ${allowEdit ? `<button type="button" class="mem-btn mem-btn-secondary mem-btn-sm" data-edit-exam="${escapeHTML(ex.id)}">Edit Paper</button>` : ''}
                            <button type="button" class="mem-btn mem-btn-secondary mem-btn-sm" data-view-subs="${escapeHTML(ex.id)}">
                              Submissions <span class="mem-tabular">(${ex.attemptCount || 0})</span>${ex.pendingGradingCount ? ` · ${ex.pendingGradingCount} pending` : ''}
                            </button>
                            <a href="mock-exam.html?course=${encodeURIComponent(ex.course)}&examId=${encodeURIComponent(ex.id)}" target="_blank" rel="noopener" class="mem-btn mem-btn-ghost mem-btn-sm">Preview ↗</a>
                            ${
                              allowDelete
                                ? isDeleting
                                  ? `<button type="button" class="mem-btn mem-btn-danger mem-btn-sm" data-confirm-del="${escapeHTML(ex.id)}">Confirm Delete</button>
                                     <button type="button" class="mem-btn mem-btn-ghost mem-btn-sm" data-cancel-del="${escapeHTML(ex.id)}">Cancel</button>`
                                  : `<button type="button" class="mem-btn mem-btn-danger-outline mem-btn-sm" data-ask-del="${escapeHTML(ex.id)}">Delete</button>`
                                : ''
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

    function renderImageUploadControl(label, currentUrl, uploadTargetAttr, clearTargetAttr, urlInputAttr, uploadKey) {
      const isBusy = state.uploadingKey === uploadKey;
      return `
        <div class="mem-field">
          <span>${escapeHTML(label)}</span>
          <div class="mem-img-upload-bar">
            <input type="text" class="mem-input" placeholder="Upload image or paste URL..." ${urlInputAttr} value="${escapeHTML(currentUrl || '')}">
            <label class="mem-btn mem-btn-secondary mem-btn-sm mem-file-btn">
              ${isBusy ? 'Uploading...' : 'Upload Image'}
              <input type="file" accept="image/*" hidden ${uploadTargetAttr} ${isBusy ? 'disabled' : ''}>
            </label>
            ${
              currentUrl
                ? `<button type="button" class="mem-icon-btn is-danger" ${clearTargetAttr} title="Remove image">Clear</button>`
                : ''
            }
          </div>
          ${
            currentUrl
              ? `<div class="mem-img-thumb-wrap"><img src="${escapeHTML(resolveMediaUrl(currentUrl))}" alt="Question visual" class="mem-img-thumb"></div>`
              : ''
          }
        </div>
      `;
    }

    function renderOptionEditorRow(optRaw, oIdx, config) {
      const opt = normalizeOptionObj(optRaw);
      const letter = String.fromCharCode(65 + oIdx);
      const uploadKey = config.uploadKey;
      const isBusy = state.uploadingKey === uploadKey;
      return `
        <div class="mem-option-card-row">
          <div class="mem-option-row-top">
            ${
              config.selectable
                ? `<label class="mem-radio-pick" title="Mark ${letter} as correct">
                    <input type="radio" name="${escapeHTML(config.radioName)}" value="${oIdx}" ${config.radioAttr} ${config.isCorrect ? 'checked' : ''}>
                    <span>${letter}</span>
                  </label>`
                : `<span class="mem-choice-letter-badge">${letter}</span>`
            }
            <input type="text" class="mem-input" placeholder="Option ${letter} text (optional if image uploaded)" ${config.textAttr} value="${escapeHTML(opt.text)}">
            <label class="mem-btn mem-btn-secondary mem-btn-sm mem-file-btn">
              ${isBusy ? 'Uploading...' : opt.imageUrl ? 'Replace Img' : 'Upload Img'}
              <input type="file" accept="image/*" hidden ${config.imgUploadAttr} ${isBusy ? 'disabled' : ''}>
            </label>
            ${
              opt.imageUrl
                ? `<button type="button" class="mem-icon-btn" ${config.imgClearAttr} title="Remove image">No Img</button>`
                : ''
            }
            ${
              config.canRemove
                ? `<button type="button" class="mem-icon-btn is-danger" ${config.removeAttr} title="Remove option">×</button>`
                : ''
            }
          </div>
          ${
            opt.imageUrl
              ? `<div class="mem-opt-thumb-row">
                  <img src="${escapeHTML(resolveMediaUrl(opt.imageUrl))}" alt="Option ${letter}" class="mem-opt-thumb">
                  <span class="mem-opt-img-note">Image attached to Option ${letter}</span>
                </div>`
              : ''
          }
        </div>
      `;
    }

    function renderListeningAudioControls(obj, idx, subIdx) {
      const isSub = subIdx !== null && subIdx !== undefined;
      const fieldPrefix = isSub ? `data-sub-field` : `data-q-field`;
      const idxAttrs = isSub
        ? `data-sec="listening" data-idx="${idx}" data-subidx="${subIdx}"`
        : `data-sec="listening" data-idx="${idx}"`;
      const audioUploadAttr = isSub ? `data-sub-audio-upload="${idx}:${subIdx}"` : `data-q-audio-upload="${idx}"`;
      const ttsAttr = isSub ? `data-sub-tts-test="${idx}:${subIdx}"` : `data-q-tts-test="${idx}"`;
      const uploadKey = isSub ? `audio_sub_${idx}_${subIdx}` : `audio_q_${idx}`;
      const isBusy = state.uploadingKey === uploadKey;

      return `
        <div class="mem-form-grid-2">
          <div class="mem-field">
            <span>Audio File / URL (MP3, WAV, M4A)</span>
            <div class="mem-audio-row">
              <input type="text" class="mem-input" placeholder="Upload audio or paste URL..." ${fieldPrefix}="audioUrl" ${idxAttrs} value="${escapeHTML(obj.audioUrl || '')}">
              <label class="mem-btn mem-btn-secondary mem-btn-sm mem-file-btn">
                ${isBusy ? 'Uploading...' : 'Upload Audio'}
                <input type="file" accept="audio/*" hidden ${audioUploadAttr} ${isBusy ? 'disabled' : ''}>
              </label>
            </div>
            ${obj.audioUrl ? `<audio controls preload="none" src="${escapeHTML(resolveMediaUrl(obj.audioUrl))}" class="mem-audio-preview"></audio>` : ''}
          </div>
          <div class="mem-field">
            <span>Or Spoken Mandarin Script (Built-in TTS)</span>
            <div class="mem-audio-row">
              <input type="text" class="mem-input" placeholder="e.g. 明天上午九点我们在学校门口见面。" ${fieldPrefix}="ttsText" ${idxAttrs} value="${escapeHTML(obj.ttsText || '')}">
              <button type="button" class="mem-btn mem-btn-secondary mem-btn-sm" ${ttsAttr}>Test Voice</button>
            </div>
          </div>
        </div>
      `;
    }

    function renderTopChoiceGroupEditor(q, idx, secKey, totalInSec) {
      const topChoices = (Array.isArray(q.topChoices) ? q.topChoices : [{}, {}, {}, {}]).map(normalizeOptionObj);
      const subs = Array.isArray(q.subQuestions) ? q.subQuestions : [];
      const secLabel = secKey === 'listening' ? 'Listening' : 'Reading';
      const groupPts = Math.round(subs.reduce((a, s) => a + (Number(s?.points) || 0), 0) * 10) / 10;

      return `
        <div class="mem-q-card mem-group-card" data-q-card="${secKey}:${idx}">
          <div class="mem-q-head">
            <div class="mem-q-title mem-tabular">
              ${secLabel} Shared Choice Bank Group #${idx + 1} · ${subs.length} question${subs.length === 1 ? '' : 's'} · ${groupPts} pts
            </div>
            <div class="mem-q-controls">
              <button type="button" class="mem-icon-btn" data-q-move="${secKey}:${idx}:-1" ${idx === 0 ? 'disabled' : ''} title="Move Up">↑</button>
              <button type="button" class="mem-icon-btn" data-q-move="${secKey}:${idx}:1" ${idx >= totalInSec - 1 ? 'disabled' : ''} title="Move Down">↓</button>
              <button type="button" class="mem-icon-btn is-danger" data-q-remove="${secKey}:${idx}" title="Remove Group">Remove Group</button>
            </div>
          </div>

          <div class="mem-form-grid-2">
            <label class="mem-field">
              <span>Group Heading / Part Title</span>
              <input type="text" class="mem-input" placeholder="e.g. Part 2 · Match each dialogue to the correct picture (A–E)" data-q-field="title" data-sec="${secKey}" data-idx="${idx}" value="${escapeHTML(q.title || '')}">
            </label>
            <label class="mem-field">
              <span>Group Instructions</span>
              <input type="text" class="mem-input" placeholder="Choose the best matching option from the bank at the top." data-q-field="instructions" data-sec="${secKey}" data-idx="${idx}" value="${escapeHTML(q.instructions || '')}">
            </label>
          </div>

          <div class="mem-bank-editor">
            <div class="mem-bank-editor-head">
              <div>
                <strong>Shared Top Choices (A–${String.fromCharCode(64 + topChoices.length)})</strong>
                <span class="mem-bank-hint">Add text, an uploaded picture, or both for each top choice.</span>
              </div>
              ${
                topChoices.length < 10
                  ? `<button type="button" class="mem-btn mem-btn-secondary mem-btn-sm" data-bank-add-opt="${secKey}:${idx}">+ Add Top Choice</button>`
                  : ''
              }
            </div>
            <div class="mem-options-stack">
              ${topChoices
                .map((opt, oIdx) =>
                  renderOptionEditorRow(opt, oIdx, {
                    selectable: false,
                    textAttr: `data-bank-opt-text="${secKey}:${idx}:${oIdx}"`,
                    imgUploadAttr: `data-bank-opt-img="${secKey}:${idx}:${oIdx}"`,
                    imgClearAttr: `data-bank-opt-clear="${secKey}:${idx}:${oIdx}"`,
                    removeAttr: `data-bank-del-opt="${secKey}:${idx}:${oIdx}"`,
                    canRemove: topChoices.length > 2,
                    uploadKey: `bank_${secKey}_${idx}_${oIdx}`
                  })
                )
                .join('')}
            </div>
          </div>

          <div class="mem-subq-section">
            <div class="mem-bank-editor-head">
              <strong>Questions Using This Top Choice Bank (${subs.length})</strong>
              <button type="button" class="mem-btn mem-btn-secondary mem-btn-sm" data-sub-add="${secKey}:${idx}">+ Add Question to Group</button>
            </div>
            <div class="mem-subq-list">
              ${subs
                .map((sub, sIdx) => {
                  const choiceOptsHtml = topChoices
                    .map((c, ci) => {
                      const ltr = String.fromCharCode(65 + ci);
                      const summary = c.text ? `${ltr}. ${c.text.slice(0, 32)}` : c.imageUrl ? `${ltr} (Uploaded Image)` : `${ltr}`;
                      return `<option value="${ci}" ${Number(sub.correctOptionIndex) === ci ? 'selected' : ''}>${escapeHTML(summary)}</option>`;
                    })
                    .join('');
                  return `
                    <div class="mem-subq-card">
                      <div class="mem-subq-head">
                        <strong class="mem-tabular">Item ${sIdx + 1}</strong>
                        <div class="mem-q-controls">
                          <button type="button" class="mem-icon-btn" data-sub-move="${secKey}:${idx}:${sIdx}:-1" ${sIdx === 0 ? 'disabled' : ''}>↑</button>
                          <button type="button" class="mem-icon-btn" data-sub-move="${secKey}:${idx}:${sIdx}:1" ${sIdx >= subs.length - 1 ? 'disabled' : ''}>↓</button>
                          ${
                            subs.length > 1
                              ? `<button type="button" class="mem-icon-btn is-danger" data-sub-remove="${secKey}:${idx}:${sIdx}">Remove</button>`
                              : ''
                          }
                        </div>
                      </div>
                      <div class="mem-form-grid-3">
                        <label class="mem-field">
                          <span>Correct Top Choice</span>
                          <select class="mem-select" data-sub-field="correctOptionIndex" data-sec="${secKey}" data-idx="${idx}" data-subidx="${sIdx}">
                            ${choiceOptsHtml}
                          </select>
                        </label>
                        <label class="mem-field">
                          <span>Points</span>
                          <input type="number" step="0.5" min="0.5" max="100" class="mem-input mem-tabular" data-sub-field="points" data-sec="${secKey}" data-idx="${idx}" data-subidx="${sIdx}" value="${escapeHTML(sub.points)}">
                        </label>
                        ${
                          secKey === 'listening'
                            ? `<label class="mem-field">
                                <span>Max Audio Replays (0 = unlimited)</span>
                                <input type="number" min="0" max="20" class="mem-input mem-tabular" data-sub-field="maxReplays" data-sec="${secKey}" data-idx="${idx}" data-subidx="${sIdx}" value="${escapeHTML(sub.maxReplays)}">
                              </label>`
                            : `<div class="mem-field"></div>`
                        }
                      </div>
                      ${secKey === 'listening' ? renderListeningAudioControls(sub, idx, sIdx) : ''}
                      ${
                        secKey === 'reading'
                          ? `<label class="mem-field">
                              <span>Short Reading Sentence / Dialogue (optional)</span>
                              <textarea rows="2" class="mem-textarea" placeholder="e.g. 他每天早上都在公园跑步。" data-sub-field="passage" data-sec="${secKey}" data-idx="${idx}" data-subidx="${sIdx}">${escapeHTML(sub.passage || '')}</textarea>
                            </label>`
                          : ''
                      }
                      <div class="mem-form-grid-2">
                        <label class="mem-field">
                          <span>Question Prompt ${secKey === 'listening' ? '(optional if audio-only)' : ''}</span>
                          <input type="text" class="mem-input" placeholder="${secKey === 'listening' ? 'e.g. Listen and choose the matching picture' : 'e.g. Match this sentence to the correct choice above'}" data-sub-field="prompt" data-sec="${secKey}" data-idx="${idx}" data-subidx="${sIdx}" value="${escapeHTML(sub.prompt || '')}">
                        </label>
                        ${renderImageUploadControl(
                          'Optional Prompt Image',
                          sub.promptImageUrl,
                          `data-sub-prompt-img="${secKey}:${idx}:${sIdx}"`,
                          `data-sub-prompt-img-clear="${secKey}:${idx}:${sIdx}"`,
                          `data-sub-field="promptImageUrl" data-sec="${secKey}" data-idx="${idx}" data-subidx="${sIdx}"`,
                          `sub_pimg_${secKey}_${idx}_${sIdx}`
                        )}
                      </div>
                      <div class="mem-form-grid-2">
                        ${
                          secKey === 'listening'
                            ? `<label class="mem-field">
                                <span>Transcript (revealed after submission)</span>
                                <input type="text" class="mem-input" placeholder="Audio transcript..." data-sub-field="transcript" data-sec="${secKey}" data-idx="${idx}" data-subidx="${sIdx}" value="${escapeHTML(sub.transcript || '')}">
                              </label>`
                            : ''
                        }
                        <label class="mem-field">
                          <span>Explanation (revealed after submission)</span>
                          <input type="text" class="mem-input" placeholder="Why is this top choice correct?" data-sub-field="explanation" data-sec="${secKey}" data-idx="${idx}" data-subidx="${sIdx}" value="${escapeHTML(sub.explanation || '')}">
                        </label>
                      </div>
                    </div>
                  `;
                })
                .join('')}
            </div>
          </div>
        </div>
      `;
    }

    function renderQuestionCardEditor(q, idx, secKey, totalInSec) {
      if ((secKey === 'listening' || secKey === 'reading') && q.type === 'top_choice_group') {
        return renderTopChoiceGroupEditor(q, idx, secKey, totalInSec);
      }

      const num = idx + 1;
      const moveControls = `
        <div class="mem-q-controls">
          <button type="button" class="mem-icon-btn" data-q-move="${secKey}:${idx}:-1" ${idx === 0 ? 'disabled' : ''} title="Move Up">↑</button>
          <button type="button" class="mem-icon-btn" data-q-move="${secKey}:${idx}:1" ${idx >= totalInSec - 1 ? 'disabled' : ''} title="Move Down">↓</button>
          <button type="button" class="mem-icon-btn is-danger" data-q-remove="${secKey}:${idx}" title="Remove Question">Remove</button>
        </div>
      `;

      if (secKey === 'listening' || secKey === 'reading') {
        const isListening = secKey === 'listening';
        const secLabel = isListening ? 'Listening' : 'Reading';
        const optsList = (Array.isArray(q.options) ? q.options : ['', '', '', '']).map(normalizeOptionObj);
        const accStr = Array.isArray(q.acceptedAnswers) ? q.acceptedAnswers.join('\n') : '';

        return `
          <div class="mem-q-card" data-q-card="${secKey}:${idx}">
            <div class="mem-q-head">
              <div class="mem-q-title mem-tabular">${secLabel} Q${num} · ${escapeHTML(questionTypeLabel(q.type))}</div>
              ${moveControls}
            </div>
            <div class="mem-form-grid-3">
              <label class="mem-field">
                <span>Question Format</span>
                <select class="mem-select" data-q-field="type" data-sec="${secKey}" data-idx="${idx}">
                  <option value="true_false" ${q.type === 'true_false' ? 'selected' : ''}>1. Right / Wrong (Image or Text)</option>
                  <option value="top_choice_group" ${q.type === 'top_choice_group' ? 'selected' : ''}>2. Shared Top Choice Bank (Group)</option>
                  <option value="mcq" ${q.type === 'mcq' ? 'selected' : ''}>3. Multiple Choice (Text / Image Options)</option>
                  ${!isListening && q.type === 'fill_blank' ? `<option value="fill_blank" selected>Fill in the Blank (Legacy)</option>` : ''}
                </select>
              </label>
              <label class="mem-field">
                <span>Points</span>
                <input type="number" step="0.5" min="0.5" max="100" class="mem-input mem-tabular" data-q-field="points" data-sec="${secKey}" data-idx="${idx}" value="${escapeHTML(q.points)}">
              </label>
              ${
                isListening
                  ? `<label class="mem-field">
                      <span>Max Audio Replays (0 = unlimited)</span>
                      <input type="number" min="0" max="20" class="mem-input mem-tabular" data-q-field="maxReplays" data-sec="${secKey}" data-idx="${idx}" value="${escapeHTML(q.maxReplays)}">
                    </label>`
                  : `<div class="mem-field"></div>`
              }
            </div>

            ${isListening ? renderListeningAudioControls(q, idx, null) : ''}

            ${
              !isListening
                ? `<label class="mem-field">
                    <span>Reading Passage / Statement (optional)</span>
                    <textarea rows="3" class="mem-textarea" placeholder="Paste Mandarin paragraph, short notice, or statement..." data-q-field="passage" data-sec="${secKey}" data-idx="${idx}">${escapeHTML(q.passage || '')}</textarea>
                  </label>`
                : ''
            }

            <div class="mem-form-grid-2">
              <label class="mem-field">
                <span>${q.type === 'true_false' ? 'Statement / Question Text (optional if image uploaded)' : 'Question Prompt'}</span>
                <input type="text" class="mem-input" placeholder="${
                  q.type === 'true_false'
                    ? 'e.g. 他正在喝咖啡。(Student chooses Right ✓ or Wrong ✗)'
                    : isListening
                    ? 'e.g. 他们明天几点见面？'
                    : 'e.g. 根据这段话，他为什么没去上班？'
                }" data-q-field="prompt" data-sec="${secKey}" data-idx="${idx}" value="${escapeHTML(q.prompt || '')}">
              </label>
              ${renderImageUploadControl(
                q.type === 'true_false' ? 'Question Image (optional · shown with Right/Wrong)' : 'Optional Question Image',
                q.promptImageUrl,
                `data-q-prompt-img="${secKey}:${idx}"`,
                `data-q-prompt-img-clear="${secKey}:${idx}"`,
                `data-q-field="promptImageUrl" data-sec="${secKey}" data-idx="${idx}"`,
                `q_pimg_${secKey}_${idx}`
              )}
            </div>

            ${
              isListening
                ? `<label class="mem-field">
                    <span>Optional Pinyin</span>
                    <input type="text" class="mem-input" placeholder="e.g. Tāmen míngtiān jǐ diǎn jiànmiàn?" data-q-field="promptPinyin" data-sec="${secKey}" data-idx="${idx}" value="${escapeHTML(q.promptPinyin || '')}">
                  </label>`
                : ''
            }

            ${
              q.type === 'true_false'
                ? `<div class="mem-options-block">
                    <div class="mem-options-label">Correct Answer (Right or Wrong)</div>
                    <div class="mem-tf-picker">
                      <label class="mem-tf-pick-card ${Number(q.correctOptionIndex) === 0 ? 'is-selected' : ''}">
                        <input type="radio" name="correct_${secKey}_${idx}" value="0" data-q-correct="${secKey}:${idx}:0" ${Number(q.correctOptionIndex) === 0 ? 'checked' : ''}>
                        <span class="mem-tf-mark is-right">✓</span>
                        <span>Right (True / Matches)</span>
                      </label>
                      <label class="mem-tf-pick-card ${Number(q.correctOptionIndex) === 1 ? 'is-selected' : ''}">
                        <input type="radio" name="correct_${secKey}_${idx}" value="1" data-q-correct="${secKey}:${idx}:1" ${Number(q.correctOptionIndex) === 1 ? 'checked' : ''}>
                        <span class="mem-tf-mark is-wrong">✗</span>
                        <span>Wrong (False / Does not match)</span>
                      </label>
                    </div>
                  </div>`
                : q.type === 'fill_blank'
                ? `<label class="mem-field">
                    <span>Accepted Answers (Auto-Graded · one per line or separated by |)</span>
                    <textarea rows="2" class="mem-textarea" placeholder="生病了\n他生病了" data-q-field="acceptedAnswers" data-sec="${secKey}" data-idx="${idx}">${escapeHTML(accStr)}</textarea>
                  </label>`
                : `<div class="mem-options-block">
                    <div class="mem-bank-editor-head">
                      <div>
                        <strong class="mem-options-label" style="margin:0;">Answer Options (select the correct option)</strong>
                        <span class="mem-bank-hint">Each option can have text, an uploaded image, or both.</span>
                      </div>
                      ${
                        optsList.length < 6
                          ? `<button type="button" class="mem-btn mem-btn-ghost mem-btn-sm" data-q-add-opt="${secKey}:${idx}">+ Add Option</button>`
                          : ''
                      }
                    </div>
                    <div class="mem-options-stack">
                      ${optsList
                        .map((opt, oIdx) =>
                          renderOptionEditorRow(opt, oIdx, {
                            selectable: true,
                            radioName: `correct_${secKey}_${idx}`,
                            radioAttr: `data-q-correct="${secKey}:${idx}:${oIdx}"`,
                            isCorrect: Number(q.correctOptionIndex) === oIdx,
                            textAttr: `data-q-opt-text="${secKey}:${idx}:${oIdx}"`,
                            imgUploadAttr: `data-q-opt-img="${secKey}:${idx}:${oIdx}"`,
                            imgClearAttr: `data-q-opt-clear="${secKey}:${idx}:${oIdx}"`,
                            removeAttr: `data-q-del-opt="${secKey}:${idx}:${oIdx}"`,
                            canRemove: optsList.length > 2,
                            uploadKey: `opt_${secKey}_${idx}_${oIdx}`
                          })
                        )
                        .join('')}
                    </div>
                  </div>`
            }

            <div class="mem-form-grid-2">
              ${
                isListening
                  ? `<label class="mem-field">
                      <span>Transcript (revealed after submission)</span>
                      <textarea rows="2" class="mem-textarea" placeholder="Audio transcript shown in grading report..." data-q-field="transcript" data-sec="${secKey}" data-idx="${idx}">${escapeHTML(q.transcript || '')}</textarea>
                    </label>`
                  : ''
              }
              <label class="mem-field">
                <span>Explanation (revealed after submission)</span>
                <textarea rows="2" class="mem-textarea" placeholder="Why is this answer correct?" data-q-field="explanation" data-sec="${secKey}" data-idx="${idx}">${escapeHTML(q.explanation || '')}</textarea>
              </label>
            </div>
          </div>
        `;
      }

      // Writing question (4 structured HSK types + legacy auto_short)
      const accStr = Array.isArray(q.acceptedAnswers) ? q.acceptedAnswers.join('\n') : '';
      const orderPreview = parseOrderItems(q.orderItemsRaw !== undefined ? q.orderItemsRaw : q.orderItems);

      return `
        <div class="mem-q-card" data-q-card="${secKey}:${idx}">
          <div class="mem-q-head">
            <div class="mem-q-title mem-tabular">Writing Q${num} · ${escapeHTML(questionTypeLabel(q.type))}</div>
            ${moveControls}
          </div>

          <div class="mem-form-grid-3">
            <label class="mem-field">
              <span>Writing Format</span>
              <select class="mem-select" data-q-field="type" data-sec="${secKey}" data-idx="${idx}">
                <option value="pinyin_to_hanzi" ${q.type === 'pinyin_to_hanzi' ? 'selected' : ''}>1. Writing Characters from Pinyin</option>
                <option value="sentence_order" ${q.type === 'sentence_order' ? 'selected' : ''}>2. Sentence Ordering</option>
                <option value="complete_sentence" ${q.type === 'complete_sentence' ? 'selected' : ''}>3. Completing Short Sentences</option>
                <option value="free_writing" ${q.type === 'free_writing' ? 'selected' : ''}>4. Free Writing (AI / Teacher Graded)</option>
                ${q.type === 'auto_short' ? `<option value="auto_short" selected>Short Answer (Legacy Auto-Graded)</option>` : ''}
              </select>
            </label>
            <label class="mem-field">
              <span>Points</span>
              <input type="number" step="0.5" min="0.5" max="100" class="mem-input mem-tabular" data-q-field="points" data-sec="${secKey}" data-idx="${idx}" value="${escapeHTML(q.points)}">
            </label>
            ${
              q.type === 'complete_sentence'
                ? `<label class="mem-field">
                    <span>Grading Strategy</span>
                    <select class="mem-select" data-q-field="gradingMode" data-sec="${secKey}" data-idx="${idx}">
                      <option value="auto_or_ai" ${q.gradingMode === 'auto_or_ai' ? 'selected' : ''}>Auto-grade accepted · AI/Teacher fallback</option>
                      <option value="auto_only" ${q.gradingMode === 'auto_only' ? 'selected' : ''}>Auto-grade accepted answers only</option>
                      <option value="ai_or_teacher" ${q.gradingMode === 'ai_or_teacher' ? 'selected' : ''}>AI / Teacher grade</option>
                    </select>
                  </label>`
                : q.type === 'free_writing'
                ? `<label class="mem-field">
                    <span>Suggested Min Characters</span>
                    <input type="number" min="0" max="2000" class="mem-input mem-tabular" data-q-field="minChars" data-sec="${secKey}" data-idx="${idx}" value="${escapeHTML(q.minChars)}">
                  </label>`
                : `<label class="mem-field">
                    <span>Max Characters</span>
                    <input type="number" min="20" max="5000" class="mem-input mem-tabular" data-q-field="maxChars" data-sec="${secKey}" data-idx="${idx}" value="${escapeHTML(q.maxChars)}">
                  </label>`
            }
          </div>

          ${
            q.type === 'pinyin_to_hanzi'
              ? `<div class="mem-form-grid-2">
                  <label class="mem-field">
                    <span>Sentence with Pinyin Prompt</span>
                    <input type="text" class="mem-input" placeholder="e.g. 我每天早上七点 qǐ 床。" data-q-field="prompt" data-sec="${secKey}" data-idx="${idx}" value="${escapeHTML(q.prompt || '')}">
                  </label>
                  <label class="mem-field">
                    <span>Highlighted Pinyin Target (optional)</span>
                    <input type="text" class="mem-input" placeholder="e.g. qǐ" data-q-field="targetPinyin" data-sec="${secKey}" data-idx="${idx}" value="${escapeHTML(q.targetPinyin || '')}">
                  </label>
                </div>`
              : q.type === 'sentence_order'
              ? `<label class="mem-field">
                  <span>Scrambled Words / Phrases (separate with / or new lines)</span>
                  <input type="text" class="mem-input" placeholder="e.g. 喜欢 / 我 / 喝 / 牛奶" data-q-field="orderItemsRaw" data-sec="${secKey}" data-idx="${idx}" value="${escapeHTML(q.orderItemsRaw !== undefined ? q.orderItemsRaw : orderPreview.join(' / '))}">
                  ${
                    orderPreview.length > 0
                      ? `<div class="mem-tile-preview-row">
                          <span class="mem-bank-hint">Student clickable tiles preview:</span>
                          ${orderPreview.map((w) => `<span class="mem-tile-preview">${escapeHTML(w)}</span>`).join('')}
                        </div>`
                      : ''
                  }
                </label>
                <label class="mem-field">
                  <span>Instruction / Prompt (optional)</span>
                  <input type="text" class="mem-input" placeholder="Arrange the words into a correct Mandarin sentence." data-q-field="prompt" data-sec="${secKey}" data-idx="${idx}" value="${escapeHTML(q.prompt || '')}">
                </label>`
              : `<label class="mem-field">
                  <span>${q.type === 'complete_sentence' ? 'Sentence with Blank (e.g. 他在______看书。)' : 'Writing Prompt / Task'}</span>
                  <textarea rows="2" class="mem-textarea" placeholder="${
                    q.type === 'complete_sentence'
                      ? 'e.g. 他在______看书。'
                      : 'e.g. Write 3–5 sentences in Chinese describing your weekend plans.'
                  }" data-q-field="prompt" data-sec="${secKey}" data-idx="${idx}">${escapeHTML(q.prompt || '')}</textarea>
                </label>`
          }

          <div class="mem-form-grid-2">
            ${renderImageUploadControl(
              q.type === 'complete_sentence' ? 'Prompt Picture (e.g. Picture of a library)' : 'Optional Reference Picture',
              q.promptImageUrl,
              `data-q-prompt-img="${secKey}:${idx}"`,
              `data-q-prompt-img-clear="${secKey}:${idx}"`,
              `data-q-field="promptImageUrl" data-sec="${secKey}" data-idx="${idx}"`,
              `q_pimg_${secKey}_${idx}`
            )}
            <label class="mem-field">
              <span>Reference Hint / Keywords (optional, shown to student)</span>
              <input type="text" class="mem-input" placeholder="${
                q.type === 'pinyin_to_hanzi'
                  ? 'e.g. Write the missing Chinese character only (or full sentence)'
                  : 'e.g. Keywords: 图书馆, 看书'
              }" data-q-field="referenceHint" data-sec="${secKey}" data-idx="${idx}" value="${escapeHTML(q.referenceHint || '')}">
            </label>
          </div>

          ${
            q.type !== 'free_writing'
              ? `<label class="mem-field">
                  <span>Accepted Answers (${q.type === 'complete_sentence' && q.gradingMode !== 'auto_only' ? 'Auto-graded on exact match; also used as sample reference for AI/Teacher' : 'Auto-Graded immediately'} · one per line or separated by |)</span>
                  <textarea rows="2" class="mem-textarea" placeholder="${
                    q.type === 'pinyin_to_hanzi'
                      ? '起\n我每天早上七点起床'
                      : q.type === 'sentence_order'
                      ? '我喜欢喝牛奶\n我喜欢喝牛奶。'
                      : '图书馆\n他在图书馆看书'
                  }" data-q-field="acceptedAnswers" data-sec="${secKey}" data-idx="${idx}">${escapeHTML(accStr)}</textarea>
                </label>`
              : ''
          }

          ${
            q.type === 'free_writing' || (q.type === 'complete_sentence' && q.gradingMode !== 'auto_only')
              ? `<label class="mem-field">
                  <span>Grading Rubric (used by AI Grader &amp; Teachers — hidden from student during exam)</span>
                  <textarea rows="2" class="mem-textarea" placeholder="e.g. Award full points if the student fills in a contextually accurate place matching the picture with correct Chinese characters." data-q-field="rubric" data-sec="${secKey}" data-idx="${idx}">${escapeHTML(q.rubric || '')}</textarea>
                </label>`
              : ''
          }

          <label class="mem-field">
            <span>Sample Answer / Explanation (revealed after submission)</span>
            <textarea rows="2" class="mem-textarea" placeholder="Optional model answer or grammar note..." data-q-field="explanation" data-sec="${secKey}" data-idx="${idx}">${escapeHTML(q.explanation || '')}</textarea>
          </label>
        </div>
      `;
    }

    function renderEditorView() {
      const d = state.draft;
      if (!d) return '';
      const totals = computeDraftTotals(d);
      const admin = isAdminRole();
      const activeSec = d.sections[state.editorSection] || d.sections.listening;
      const courseOptions = Array.from(new Set([...state.availableCourses, d.course].filter(Boolean)));

      return `
        <div class="mem-editor-header">
          <button type="button" class="mem-btn mem-btn-ghost" id="memEditorBack">← Back to Exam Papers</button>
          <div class="mem-editor-summary mem-tabular">
            <span>${totals.totalCount} questions</span>
            <span>·</span>
            <span>${totals.totalPoints} total pts</span>
            <span>·</span>
            <span>L ${totals.listeningPoints} · R ${totals.readingPoints} · W ${totals.writingPoints}</span>
          </div>
          <button type="button" class="mem-btn mem-btn-primary" id="memEditorSave" ${state.saving ? 'disabled' : ''}>
            ${state.saving ? 'Saving...' : d.id ? 'Save Changes' : 'Create Mock Exam'}
          </button>
        </div>

        <div class="mem-card">
          <h3 class="mem-card-title">Exam Settings &amp; Visibility</h3>
          <div class="mem-form-grid-2">
            <label class="mem-field">
              <span>Exam Paper Title *</span>
              <input type="text" id="memDraftTitle" class="mem-input" placeholder="e.g. HSK 2 Official Mock Paper 1" value="${escapeHTML(d.title || '')}">
            </label>
            <label class="mem-field">
              <span>Course *</span>
              <select id="memDraftCourse" class="mem-select">
                ${courseOptions.map((c) => `<option value="${escapeHTML(c)}" ${d.course === c ? 'selected' : ''}>${escapeHTML(c)}</option>`).join('')}
              </select>
            </label>
          </div>
          <div class="mem-form-grid-3">
            <label class="mem-field">
              <span>Time Limit (Minutes)</span>
              <input type="number" id="memDraftDuration" min="1" max="240" class="mem-input mem-tabular" value="${escapeHTML(d.durationMinutes)}">
            </label>
            <label class="mem-field">
              <span>Pass Score (%)</span>
              <input type="number" id="memDraftPass" min="0" max="100" class="mem-input mem-tabular" value="${escapeHTML(d.passScorePercent)}">
            </label>
            <label class="mem-field">
              <span>Open Writing &amp; Free-Writing Grading</span>
              <select id="memDraftWritingMode" class="mem-select">
                <option value="ai_and_teacher" ${d.writingGradingMode === 'ai_and_teacher' ? 'selected' : ''}>AI Auto-Grade + Teacher Override</option>
                <option value="teacher_only" ${d.writingGradingMode === 'teacher_only' ? 'selected' : ''}>Teacher Manual Grading Later</option>
              </select>
            </label>
          </div>
          <div class="mem-form-grid-2">
            <label class="mem-field">
              <span>Student Access Policy ${admin ? '(Admin Control)' : '(Managed by Admin)'}</span>
              ${
                admin
                  ? `<select id="memDraftAccess" class="mem-select">
                      <option value="any_signed_in" ${d.accessPolicy === 'any_signed_in' ? 'selected' : ''}>Any Signed-in Student</option>
                      <option value="lesson_buyers" ${d.accessPolicy === 'lesson_buyers' ? 'selected' : ''}>Students Who Bought Any Lesson in Course (or Full Course)</option>
                      <option value="course_buyers" ${d.accessPolicy === 'course_buyers' ? 'selected' : ''}>Students Who Bought Full Course Only</option>
                    </select>`
                  : `<div class="mem-readonly-box">${escapeHTML(accessPolicyLabel(d.accessPolicy))} — Only Admins can change purchase requirements.</div>`
              }
            </label>
            <div class="mem-field">
              <span>Lesson Page Visibility</span>
              <label class="mem-toggle-row mem-toggle-box">
                <input type="checkbox" id="memDraftShow" class="mem-toggle-input" ${d.showInLessonPage ? 'checked' : ''}>
                <span class="mem-toggle-track"></span>
                <span class="mem-toggle-label">${d.showInLessonPage ? 'Show in Lesson Page (Visible to students)' : 'Hidden Draft (Not shown on Lesson Page)'}</span>
              </label>
            </div>
          </div>
          <div class="mem-form-grid-2">
            <label class="mem-field">
              <span>Short Description</span>
              <textarea rows="2" id="memDraftDesc" class="mem-textarea" placeholder="Brief summary shown on the Mock Exam list...">${escapeHTML(d.description || '')}</textarea>
            </label>
            <label class="mem-field">
              <span>Exam Briefing Instructions</span>
              <textarea rows="2" id="memDraftInstr" class="mem-textarea" placeholder="Rules shown to students right before starting the timer...">${escapeHTML(d.instructions || '')}</textarea>
            </label>
          </div>
        </div>

        <div class="mem-card">
          <div class="mem-section-tabs" role="tablist">
            <button type="button" class="mem-sec-tab ${state.editorSection === 'listening' ? 'is-active' : ''}" data-editor-sec="listening">
              Listening <span class="mem-tabular">(${totals.listeningCount} · ${totals.listeningPoints} pts)</span>
            </button>
            <button type="button" class="mem-sec-tab ${state.editorSection === 'reading' ? 'is-active' : ''}" data-editor-sec="reading">
              Reading <span class="mem-tabular">(${totals.readingCount} · ${totals.readingPoints} pts)</span>
            </button>
            <button type="button" class="mem-sec-tab ${state.editorSection === 'writing' ? 'is-active' : ''}" data-editor-sec="writing">
              Writing <span class="mem-tabular">(${totals.writingCount} · ${totals.writingPoints} pts)</span>
            </button>
          </div>

          <label class="mem-field" style="margin-bottom: 16px;">
            <span>${escapeHTML(activeSec.title)} Section Instructions</span>
            <input type="text" id="memSecInstr" class="mem-input" value="${escapeHTML(activeSec.instructions || '')}" placeholder="Instructions displayed at the top of this section...">
          </label>

          ${
            state.editorSection === 'listening'
              ? (() => {
                  const fullAudioUrl = String(d.sections?.listening?.audioUrl || '').trim();
                  const isFullUploading = state.uploadingKey === 'full_listening_audio';
                  return `
                    <div class="mem-master-audio-box ${fullAudioUrl ? 'is-active' : ''}">
                      <div class="mem-master-audio-head">
                        <div>
                          <div class="mem-master-audio-title">Full-Section Listening Audio (Single Continuous Exam Track)</div>
                          <p class="mem-master-audio-desc">
                            Upload one complete audio recording at the top of Listening. Students can only click <strong>Play once</strong> — it cannot be paused, stopped, or scrubbed, stays on Listening until finished, and automatically hides per-question audio boxes.
                          </p>
                        </div>
                        ${fullAudioUrl ? `<span class="mem-master-audio-status">Active · Single-Play Locked</span>` : ''}
                      </div>
                      <div class="mem-audio-row">
                        <input type="text" id="memListeningFullAudioUrl" class="mem-input" placeholder="Upload full Listening MP3 / WAV / M4A (up to 50 MB) or paste audio URL..." value="${escapeHTML(fullAudioUrl)}">
                        <label class="mem-btn mem-btn-primary mem-btn-sm mem-file-btn">
                          ${isFullUploading ? escapeHTML(state.uploadProgressText || 'Uploading...') : fullAudioUrl ? 'Replace Audio' : 'Upload Full Audio'}
                          <input type="file" id="memListeningFullAudioUpload" accept="audio/*" hidden ${isFullUploading ? 'disabled' : ''}>
                        </label>
                        ${
                          fullAudioUrl
                            ? `<button type="button" id="memListeningFullAudioClear" class="mem-btn mem-btn-danger-outline mem-btn-sm">Remove</button>`
                            : ''
                        }
                      </div>
                      ${
                        fullAudioUrl
                          ? `<div class="mem-master-audio-preview-wrap">
                               <span class="mem-master-audio-preview-label">Teacher Preview (students will only see a locked Play-Once bar):</span>
                               <audio controls preload="metadata" src="${escapeHTML(resolveMediaUrl(fullAudioUrl))}" class="mem-audio-preview"></audio>
                             </div>`
                          : ''
                      }
                    </div>
                  `;
                })()
              : ''
          }

          <div class="mem-q-list">
            ${
              activeSec.questions.length === 0
                ? `<div class="mem-empty mem-empty-compact">No questions in ${escapeHTML(activeSec.title)} yet. Add one below.</div>`
                : activeSec.questions
                    .map((q, idx) => renderQuestionCardEditor(q, idx, state.editorSection, activeSec.questions.length))
                    .join('')
            }
          </div>

          <div class="mem-add-q-bar">
            ${
              state.editorSection === 'listening'
                ? `<button type="button" class="mem-btn mem-btn-secondary" data-add-q="listening:true_false">+ Right / Wrong (Image or Text)</button>
                   <button type="button" class="mem-btn mem-btn-secondary" data-add-q="listening:top_choice_group">+ Shared Top Choice Bank Group</button>
                   <button type="button" class="mem-btn mem-btn-secondary" data-add-q="listening:mcq">+ Multiple Choice (Text / Image)</button>`
                : state.editorSection === 'reading'
                ? `<button type="button" class="mem-btn mem-btn-secondary" data-add-q="reading:true_false">+ Right / Wrong (Image or Text)</button>
                   <button type="button" class="mem-btn mem-btn-secondary" data-add-q="reading:top_choice_group">+ Shared Top Choice Bank Group</button>
                   <button type="button" class="mem-btn mem-btn-secondary" data-add-q="reading:mcq">+ Multiple Choice (Text / Image)</button>`
                : `<button type="button" class="mem-btn mem-btn-secondary" data-add-q="writing:pinyin_to_hanzi">+ Characters from Pinyin</button>
                   <button type="button" class="mem-btn mem-btn-secondary" data-add-q="writing:sentence_order">+ Sentence Ordering</button>
                   <button type="button" class="mem-btn mem-btn-secondary" data-add-q="writing:complete_sentence">+ Completing Short Sentence</button>
                   <button type="button" class="mem-btn mem-btn-secondary" data-add-q="writing:free_writing">+ Free Writing</button>`
            }
          </div>
        </div>
      `;
    }

    function renderSubmissionsView() {
      const qSearch = String(state.subSearch || '').trim().toLowerCase();
      const filtered = state.attempts.filter((a) => {
        if (state.subExamFilter !== 'all' && a.examId !== state.subExamFilter) return false;
        if (state.subStatusFilter !== 'all' && a.status !== state.subStatusFilter) return false;
        if (qSearch) {
          const hay = `${a.studentName} ${a.studentEmail} ${a.examTitle} ${a.course}`.toLowerCase();
          if (!hay.includes(qSearch)) return false;
        }
        return true;
      });

      return `
        <div class="mem-filter-bar">
          <input type="search" id="memSubSearch" class="mem-input mem-search" placeholder="Search student name, email, or exam..." value="${escapeHTML(state.subSearch)}">
          <select id="memSubExamFilter" class="mem-select" aria-label="Filter by exam">
            <option value="all">All Mock Exams</option>
            ${state.exams.map((ex) => `<option value="${escapeHTML(ex.id)}" ${state.subExamFilter === ex.id ? 'selected' : ''}>${escapeHTML(ex.course)} — ${escapeHTML(ex.title)}</option>`).join('')}
          </select>
          <select id="memSubStatusFilter" class="mem-select" aria-label="Filter by status">
            <option value="all" ${state.subStatusFilter === 'all' ? 'selected' : ''}>All Statuses</option>
            <option value="pending_teacher_review" ${state.subStatusFilter === 'pending_teacher_review' ? 'selected' : ''}>Needs Teacher Grading</option>
            <option value="graded" ${state.subStatusFilter === 'graded' ? 'selected' : ''}>Graded</option>
          </select>
        </div>

        ${
          state.loadingAttempts
            ? `<div class="mem-empty">Loading student submissions...</div>`
            : filtered.length === 0
            ? `<div class="mem-empty">
                 <div class="mem-empty-title">No student submissions found</div>
                 <p>Once students submit mock exams, their Listening, Reading, and Writing results will appear here for review and grading.</p>
               </div>`
            : `<div class="mem-table-wrap">
                <table class="mem-table">
                  <thead>
                    <tr>
                      <th>Student</th>
                      <th>Mock Exam</th>
                      <th>Sections (L / R / W)</th>
                      <th>Total Score</th>
                      <th>Status</th>
                      <th>Submitted</th>
                      <th style="text-align:right;">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${filtered
                      .map((a) => {
                        const isPending = a.status === 'pending_teacher_review';
                        return `
                          <tr>
                            <td>
                              <div class="mem-cell-strong">${escapeHTML(a.studentName || 'Student')}</div>
                              <div class="mem-cell-sub">${escapeHTML(a.studentEmail || '')}</div>
                            </td>
                            <td>
                              <div class="mem-cell-strong">${escapeHTML(a.examTitle || '')}</div>
                              <div class="mem-cell-sub">${escapeHTML(a.course || '')} · ${formatDurationSeconds(a.elapsedSeconds)}${a.autoSubmitted ? ' · Auto-submitted' : ''}</div>
                            </td>
                            <td class="mem-tabular">
                              <div class="mem-cell-sub">L ${a.listeningScore}/${a.listeningMax} · R ${a.readingScore}/${a.readingMax} · W ${a.writingScore}/${a.writingMax}</div>
                            </td>
                            <td class="mem-tabular">
                              <div class="mem-cell-strong">${a.totalScore} / ${a.maxScore} (${a.percentage}%)</div>
                            </td>
                            <td>
                              ${
                                isPending
                                  ? `<span class="mem-status-text is-pending">Needs Teacher Grading</span>`
                                  : a.passed
                                  ? `<span class="mem-status-text is-pass">Graded · Passed</span>`
                                  : `<span class="mem-status-text is-fail">Graded · Not Passed</span>`
                              }
                            </td>
                            <td class="mem-tabular mem-cell-sub">${escapeHTML(formatDateTime(a.submittedAt))}</td>
                            <td style="text-align:right;">
                              <button type="button" class="mem-btn mem-btn-secondary mem-btn-sm" data-open-attempt="${escapeHTML(a.id)}">${canPerm('gradeAttempts') ? 'Review &amp; Grade' : 'View Report'}</button>
                            </td>
                          </tr>
                        `;
                      })
                      .join('')}
                  </tbody>
                </table>
              </div>`
        }
      `;
    }

    function renderGradeAttemptView() {
      const a = state.activeAttempt;
      if (!a) return '';
      const items = Array.isArray(a?.grading?.items) ? a.grading.items : [];
      const hasAiGradable = items.some(
        (it) =>
          it.section === 'writing' &&
          String(it.studentAnswer || '').trim() &&
          (it.type === 'free_writing' ||
            (it.type === 'complete_sentence' && it.gradingMode !== 'auto_only' && it.gradingSource !== 'auto'))
      );

      const allowGrade = canPerm('gradeAttempts');
      const gradeRoAttr = allowGrade ? '' : 'disabled readonly';

      return `
        <div class="mem-editor-header">
          <button type="button" class="mem-btn mem-btn-ghost" id="memGradeBack">← Back to Submissions</button>
          <div class="mem-editor-summary mem-tabular">
            <strong>${escapeHTML(a.studentName)}</strong>
            <span>·</span>
            <span>${escapeHTML(a.examTitle)}</span>
            <span>·</span>
            <span>${a.totalScore} / ${a.maxScore} (${a.percentage}%)</span>
          </div>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            ${
              allowGrade && hasAiGradable
                ? `<button type="button" class="mem-btn mem-btn-secondary" id="memBtnRunAiGrade" ${state.aiGrading ? 'disabled' : ''}>
                    ${state.aiGrading ? 'AI Grading...' : 'Run AI Grade on Open Writing'}
                  </button>`
                : ''
            }
            ${
              allowGrade
                ? `<button type="button" class="mem-btn mem-btn-primary" id="memBtnSaveGrades" ${state.saving ? 'disabled' : ''}>
                    ${state.saving ? 'Saving...' : 'Save Grades & Feedback'}
                  </button>`
                : ''
            }
          </div>
        </div>

        <div class="mem-kpi-grid">
          <div class="mem-kpi-card">
            <div class="mem-kpi-label">Listening</div>
            <div class="mem-kpi-value mem-tabular">${a.listeningScore} / ${a.listeningMax}</div>
          </div>
          <div class="mem-kpi-card">
            <div class="mem-kpi-label">Reading</div>
            <div class="mem-kpi-value mem-tabular">${a.readingScore} / ${a.readingMax}</div>
          </div>
          <div class="mem-kpi-card">
            <div class="mem-kpi-label">Writing</div>
            <div class="mem-kpi-value mem-tabular">${a.writingScore} / ${a.writingMax}</div>
          </div>
          <div class="mem-kpi-card">
            <div class="mem-kpi-label">Status</div>
            <div class="mem-kpi-value" style="font-size:1.05rem;">
              ${a.status === 'pending_teacher_review' ? 'Pending Teacher Review' : a.passed ? 'Passed' : 'Not Passed'}
            </div>
          </div>
        </div>

        <div class="mem-card">
          <label class="mem-field">
            <span>Overall Teacher Summary Note (shown to student on their Grading Report)</span>
            <textarea rows="2" id="memTeacherSummaryNote" class="mem-textarea" placeholder="Optional overall feedback for this attempt..." ${gradeRoAttr}>${escapeHTML(state.summaryNoteDraft)}</textarea>
          </label>
        </div>

        <div class="mem-grade-list">
          ${items
            .map((item, idx) => {
              const draft = state.gradeDrafts[item.questionId] || { score: item.score, teacherFeedback: item.teacherFeedback || '' };
              const isOpenWriting = item.type === 'free_writing' || (item.type === 'complete_sentence' && item.gradingMode !== 'auto_only');
              const srcLabel =
                item.gradingSource === 'teacher'
                  ? 'Graded by Teacher'
                  : item.gradingSource === 'ai'
                  ? 'AI Graded'
                  : item.gradingSource === 'pending_teacher'
                  ? 'Needs Teacher Grading'
                  : 'Auto-Graded';
              return `
                <div class="mem-grade-item ${item.needsTeacherReview ? 'is-pending' : ''}">
                  <div class="mem-grade-item-head">
                    <div>
                      <span class="mem-grade-sec-label">${escapeHTML(String(item.section || '').toUpperCase())} Q${idx + 1}</span>
                      <span>·</span>
                      <span>${escapeHTML(questionTypeLabel(item.type))}</span>
                      ${item.groupTitle ? `<span>·</span><span>${escapeHTML(item.groupTitle)}</span>` : ''}
                      <span>·</span>
                      <span>${escapeHTML(srcLabel)}</span>
                    </div>
                    <div class="mem-tabular"><strong>${draft.score} / ${item.maxPoints} pts</strong></div>
                  </div>
                  ${item.passage ? `<div class="mem-grade-passage">${escapeHTML(item.passage)}</div>` : ''}
                  ${item.promptImageUrl ? `<div class="mem-img-thumb-wrap"><img src="${escapeHTML(resolveMediaUrl(item.promptImageUrl))}" alt="Question visual" class="mem-img-thumb"></div>` : ''}
                  <div class="mem-grade-prompt">${escapeHTML(item.prompt || '(Audio / visual prompt)')}</div>
                  ${
                    Array.isArray(item.orderItems) && item.orderItems.length > 0
                      ? `<div class="mem-grade-meta-line"><strong>Scrambled Words:</strong> ${escapeHTML(item.orderItems.join(' / '))}</div>`
                      : ''
                  }
                  <div class="mem-grade-answer-box">
                    <div class="mem-grade-box-label">Student Answer</div>
                    <div class="mem-grade-box-val">
                      ${item.studentAnswerDisplay ? escapeHTML(item.studentAnswerDisplay).replace(/\n/g, '<br>') : '<em>No answer submitted</em>'}
                      ${item.studentOptionImageUrl ? `<div class="mem-img-thumb-wrap"><img src="${escapeHTML(resolveMediaUrl(item.studentOptionImageUrl))}" alt="Student selected image" class="mem-opt-thumb"></div>` : ''}
                    </div>
                  </div>
                  ${
                    item.correctAnswerDisplay || item.correctOptionImageUrl
                      ? `<div class="mem-grade-meta-line">
                          <strong>Correct / Accepted:</strong> ${escapeHTML(item.correctAnswerDisplay || '')}
                          ${item.correctOptionImageUrl ? `<div class="mem-img-thumb-wrap"><img src="${escapeHTML(resolveMediaUrl(item.correctOptionImageUrl))}" alt="Correct option image" class="mem-opt-thumb"></div>` : ''}
                        </div>`
                      : ''
                  }
                  ${item.rubric ? `<div class="mem-grade-meta-line"><strong>Rubric:</strong> ${escapeHTML(item.rubric)}</div>` : ''}
                  ${
                    item.aiFeedback
                      ? `<div class="mem-ai-note">
                          <strong>AI Evaluation:</strong> ${escapeHTML(item.aiFeedback)}
                          ${item.aiStrengths ? `<div><strong>Strengths:</strong> ${escapeHTML(item.aiStrengths)}</div>` : ''}
                          ${item.aiImprovements ? `<div><strong>Suggestions:</strong> ${escapeHTML(item.aiImprovements)}</div>` : ''}
                        </div>`
                      : ''
                  }
                  <div class="mem-grade-edit-row ${isOpenWriting ? 'is-highlighted' : ''}">
                    <label class="mem-field" style="max-width:160px;">
                      <span>Score (max ${item.maxPoints})</span>
                      <input type="number" step="0.5" min="0" max="${item.maxPoints}" class="mem-input mem-tabular" data-grade-score="${escapeHTML(item.questionId)}" value="${escapeHTML(draft.score)}" ${gradeRoAttr}>
                    </label>
                    <label class="mem-field" style="flex:1;">
                      <span>Teacher Feedback (optional)</span>
                      <input type="text" class="mem-input" placeholder="Add specific feedback for the student..." data-grade-fb="${escapeHTML(item.questionId)}" value="${escapeHTML(draft.teacherFeedback || '')}" ${gradeRoAttr}>
                    </label>
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
      `;
    }

    function bindEvents() {
      const root = state.container;
      if (!root) return;

      root.querySelectorAll('[data-mem-view]').forEach((btn) => {
        btn.onclick = () => {
          const next = btn.getAttribute('data-mem-view');
          state.error = '';
          state.notice = '';
          if (next === 'submissions') {
            state.view = 'submissions';
            void loadAttempts(state.subExamFilter);
          } else {
            state.view = 'papers';
            render();
          }
        };
      });

      const refreshBtn = root.querySelector('#memBtnRefresh');
      if (refreshBtn) {
        refreshBtn.onclick = () => {
          if (state.view === 'submissions') void loadAttempts(state.subExamFilter);
          else void loadExams(false, true);
        };
      }

      const createBtn = root.querySelector('#memBtnCreate');
      if (createBtn) createBtn.onclick = openNewExamEditor;

      const emptyCreateBtn = root.querySelector('#memEmptyCreateBtn');
      if (emptyCreateBtn) emptyCreateBtn.onclick = openNewExamEditor;

      // Papers list filters & actions
      const searchIn = root.querySelector('#memSearchInput');
      if (searchIn) {
        searchIn.oninput = (e) => {
          const pos = e.target.selectionStart;
          state.search = e.target.value || '';
          render();
          const nextEl = state.container?.querySelector('#memSearchInput');
          if (nextEl) {
            nextEl.focus();
            try { nextEl.setSelectionRange(pos, pos); } catch (_) {}
          }
        };
      }
      const cFilter = root.querySelector('#memCourseFilter');
      if (cFilter) cFilter.onchange = (e) => { state.courseFilter = e.target.value || 'all'; render(); };

      const vFilter = root.querySelector('#memVisFilter');
      if (vFilter) vFilter.onchange = (e) => { state.visibilityFilter = e.target.value || 'all'; render(); };

      root.querySelectorAll('[data-toggle-show]').forEach((cb) => {
        cb.onchange = () => {
          const id = cb.getAttribute('data-toggle-show');
          const ex = state.exams.find((x) => x.id === id);
          if (ex) void toggleShowInLessonPage(ex);
        };
      });

      root.querySelectorAll('[data-edit-exam]').forEach((btn) => {
        btn.onclick = () => {
          const id = btn.getAttribute('data-edit-exam');
          const ex = state.exams.find((x) => x.id === id);
          if (ex) openEditExam(ex);
        };
      });

      root.querySelectorAll('[data-view-subs]').forEach((btn) => {
        btn.onclick = () => {
          const id = btn.getAttribute('data-view-subs');
          state.subExamFilter = id || 'all';
          state.view = 'submissions';
          void loadAttempts(state.subExamFilter);
        };
      });

      root.querySelectorAll('[data-ask-del]').forEach((btn) => {
        btn.onclick = () => { state.confirmDeleteId = btn.getAttribute('data-ask-del') || ''; render(); };
      });
      root.querySelectorAll('[data-cancel-del]').forEach((btn) => {
        btn.onclick = () => { state.confirmDeleteId = ''; render(); };
      });
      root.querySelectorAll('[data-confirm-del]').forEach((btn) => {
        btn.onclick = () => { const id = btn.getAttribute('data-confirm-del'); if (id) void deleteExam(id); };
      });

      // Editor view events
      const backBtn = root.querySelector('#memEditorBack');
      if (backBtn) {
        backBtn.onclick = () => { state.view = 'papers'; state.draft = null; render(); };
      }
      const saveBtn = root.querySelector('#memEditorSave');
      if (saveBtn) saveBtn.onclick = () => void saveDraftExam();

      if (state.view === 'editor' && state.draft) {
        const d = state.draft;
        const bindVal = (sel, key, transform) => {
          const el = root.querySelector(sel);
          if (!el) return;
          el.oninput = el.onchange = (e) => {
            d[key] = transform ? transform(e.target) : e.target.value;
          };
        };
        bindVal('#memDraftTitle', 'title', (el) => el.value);
        bindVal('#memDraftCourse', 'course', (el) => el.value);
        bindVal('#memDraftDuration', 'durationMinutes', (el) => Math.max(1, Math.min(240, Number(el.value) || 45)));
        bindVal('#memDraftPass', 'passScorePercent', (el) => Math.max(0, Math.min(100, Number(el.value) || 60)));
        bindVal('#memDraftWritingMode', 'writingGradingMode', (el) => el.value);
        bindVal('#memDraftAccess', 'accessPolicy', (el) => el.value);
        bindVal('#memDraftDesc', 'description', (el) => el.value);
        bindVal('#memDraftInstr', 'instructions', (el) => el.value);

        const showCb = root.querySelector('#memDraftShow');
        if (showCb) {
          showCb.onchange = (e) => { d.showInLessonPage = Boolean(e.target.checked); render(); };
        }

        const secInstr = root.querySelector('#memSecInstr');
        if (secInstr) {
          secInstr.oninput = (e) => { d.sections[state.editorSection].instructions = e.target.value; };
        }

        const fullAudioInp = root.querySelector('#memListeningFullAudioUrl');
        if (fullAudioInp) {
          fullAudioInp.oninput = (e) => {
            if (!d.sections.listening) d.sections.listening = { title: 'Listening', instructions: '', audioUrl: '', questions: [] };
            d.sections.listening.audioUrl = e.target.value;
          };
          fullAudioInp.onchange = () => render();
        }
        const fullAudioUpload = root.querySelector('#memListeningFullAudioUpload');
        if (fullAudioUpload) {
          fullAudioUpload.onchange = async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            try {
              const url = await uploadMediaFile(file, 'full_listening_audio');
              if (url && d.sections.listening) {
                d.sections.listening.audioUrl = url;
                notify('Full-section Listening audio uploaded. Click Save Changes to persist.', false);
              }
            } catch (err) {
              notify(err.message || 'Full Listening audio upload failed.', true);
            }
            render();
          };
        }
        const fullAudioClear = root.querySelector('#memListeningFullAudioClear');
        if (fullAudioClear) {
          fullAudioClear.onclick = () => {
            if (d.sections.listening) {
              d.sections.listening.audioUrl = '';
              notify('Full-section Listening audio removed.', false);
              render();
            }
          };
        }

        root.querySelectorAll('[data-editor-sec]').forEach((tab) => {
          tab.onclick = () => { state.editorSection = tab.getAttribute('data-editor-sec') || 'listening'; render(); };
        });

        root.querySelectorAll('[data-add-q]').forEach((btn) => {
          btn.onclick = () => {
            const [secKey, qType] = String(btn.getAttribute('data-add-q') || '').split(':');
            if (d.sections[secKey]) {
              d.sections[secKey].questions.push(createEmptyQuestion(secKey, qType));
              render();
            }
          };
        });

        root.querySelectorAll('[data-q-move]').forEach((btn) => {
          btn.onclick = () => {
            const [secKey, idxStr, deltaStr] = String(btn.getAttribute('data-q-move') || '').split(':');
            const idx = Number(idxStr);
            const delta = Number(deltaStr);
            const arr = d.sections[secKey]?.questions;
            if (!Array.isArray(arr)) return;
            const target = idx + delta;
            if (target < 0 || target >= arr.length) return;
            const tmp = arr[idx];
            arr[idx] = arr[target];
            arr[target] = tmp;
            render();
          };
        });

        root.querySelectorAll('[data-q-remove]').forEach((btn) => {
          btn.onclick = () => {
            const [secKey, idxStr] = String(btn.getAttribute('data-q-remove') || '').split(':');
            const idx = Number(idxStr);
            if (Array.isArray(d.sections[secKey]?.questions)) {
              d.sections[secKey].questions.splice(idx, 1);
              render();
            }
          };
        });

        // Question field edits
        root.querySelectorAll('[data-q-field]').forEach((el) => {
          const field = el.getAttribute('data-q-field');
          const secKey = el.getAttribute('data-sec');
          const idx = Number(el.getAttribute('data-idx'));
          const handler = (e) => {
            const q = d.sections[secKey]?.questions?.[idx];
            if (!q) return;
            const val = e.target.value;
            if (field === 'type') {
              const replacement = createEmptyQuestion(secKey, val);
              replacement.id = q.id;
              if (val !== 'top_choice_group' && q.type !== 'top_choice_group') {
                replacement.prompt = q.prompt || replacement.prompt;
                replacement.promptImageUrl = q.promptImageUrl || '';
                replacement.explanation = q.explanation || '';
                replacement.points = q.points || replacement.points;
                if (secKey === 'listening') {
                  replacement.audioUrl = q.audioUrl || '';
                  replacement.ttsText = q.ttsText || '';
                  replacement.maxReplays = q.maxReplays ?? 2;
                  replacement.transcript = q.transcript || '';
                  replacement.promptPinyin = q.promptPinyin || '';
                } else if (secKey === 'reading') {
                  replacement.passage = q.passage || '';
                } else {
                  replacement.referenceHint = q.referenceHint || '';
                  replacement.rubric = q.rubric || '';
                  if (val !== 'free_writing' && Array.isArray(q.acceptedAnswers)) {
                    replacement.acceptedAnswers = q.acceptedAnswers;
                  }
                }
              }
              d.sections[secKey].questions[idx] = replacement;
              render();
              return;
            }
            if (field === 'gradingMode') {
              q.gradingMode = val;
              render();
              return;
            }
            if (field === 'points') {
              q.points = Math.max(0.5, Math.min(100, Number(val) || 1));
              return;
            }
            if (field === 'maxReplays' || field === 'minChars' || field === 'maxChars') {
              q[field] = Math.max(0, Math.round(Number(val) || 0));
              return;
            }
            if (field === 'acceptedAnswers') {
              q.acceptedAnswers = String(val || '').split(/\r?\n|\|/).map((s) => s.trim()).filter(Boolean);
              return;
            }
            if (field === 'orderItemsRaw') {
              q.orderItemsRaw = val;
              q.orderItems = parseOrderItems(val);
              return;
            }
            q[field] = val;
          };
          el.oninput = handler;
          if (el.tagName === 'SELECT') el.onchange = handler;
        });

        // Question prompt image upload & clear
        root.querySelectorAll('[data-q-prompt-img]').forEach((input) => {
          input.onchange = async () => {
            const [secKey, idxStr] = String(input.getAttribute('data-q-prompt-img') || '').split(':');
            const idx = Number(idxStr);
            const file = input.files && input.files[0];
            if (!file) return;
            try {
              const url = await uploadMediaFile(file, `q_pimg_${secKey}_${idx}`);
              const q = d.sections[secKey]?.questions?.[idx];
              if (q && url) {
                q.promptImageUrl = url;
                notify('Question image uploaded.', false);
              }
            } catch (err) {
              notify(err.message || 'Image upload failed.', true);
            }
            render();
          };
        });
        root.querySelectorAll('[data-q-prompt-img-clear]').forEach((btn) => {
          btn.onclick = () => {
            const [secKey, idxStr] = String(btn.getAttribute('data-q-prompt-img-clear') || '').split(':');
            const q = d.sections[secKey]?.questions?.[Number(idxStr)];
            if (q) { q.promptImageUrl = ''; render(); }
          };
        });

        // MCQ option text / image / add / remove / correct
        root.querySelectorAll('[data-q-opt-text]').forEach((el) => {
          el.oninput = (e) => {
            const [secKey, idxStr, oIdxStr] = String(el.getAttribute('data-q-opt-text') || '').split(':');
            const q = d.sections[secKey]?.questions?.[Number(idxStr)];
            const oIdx = Number(oIdxStr);
            if (q && Array.isArray(q.options)) {
              q.options[oIdx] = { ...normalizeOptionObj(q.options[oIdx]), text: e.target.value };
            }
          };
        });
        root.querySelectorAll('[data-q-opt-img]').forEach((input) => {
          input.onchange = async () => {
            const [secKey, idxStr, oIdxStr] = String(input.getAttribute('data-q-opt-img') || '').split(':');
            const idx = Number(idxStr);
            const oIdx = Number(oIdxStr);
            const file = input.files && input.files[0];
            if (!file) return;
            try {
              const url = await uploadMediaFile(file, `opt_${secKey}_${idx}_${oIdx}`);
              const q = d.sections[secKey]?.questions?.[idx];
              if (q && Array.isArray(q.options) && url) {
                q.options[oIdx] = { ...normalizeOptionObj(q.options[oIdx]), imageUrl: url };
                notify(`Option ${String.fromCharCode(65 + oIdx)} image uploaded.`, false);
              }
            } catch (err) {
              notify(err.message || 'Option image upload failed.', true);
            }
            render();
          };
        });
        root.querySelectorAll('[data-q-opt-clear]').forEach((btn) => {
          btn.onclick = () => {
            const [secKey, idxStr, oIdxStr] = String(btn.getAttribute('data-q-opt-clear') || '').split(':');
            const q = d.sections[secKey]?.questions?.[Number(idxStr)];
            const oIdx = Number(oIdxStr);
            if (q && Array.isArray(q.options)) {
              q.options[oIdx] = { ...normalizeOptionObj(q.options[oIdx]), imageUrl: '' };
              render();
            }
          };
        });
        root.querySelectorAll('[data-q-correct]').forEach((el) => {
          el.onchange = () => {
            const [secKey, idxStr, oIdxStr] = String(el.getAttribute('data-q-correct') || '').split(':');
            const q = d.sections[secKey]?.questions?.[Number(idxStr)];
            if (q) {
              q.correctOptionIndex = Number(oIdxStr);
              if (q.type === 'true_false') render();
            }
          };
        });
        root.querySelectorAll('[data-q-add-opt]').forEach((btn) => {
          btn.onclick = () => {
            const [secKey, idxStr] = String(btn.getAttribute('data-q-add-opt') || '').split(':');
            const q = d.sections[secKey]?.questions?.[Number(idxStr)];
            if (q && Array.isArray(q.options) && q.options.length < 6) {
              q.options.push({ text: '', imageUrl: '' });
              render();
            }
          };
        });
        root.querySelectorAll('[data-q-del-opt]').forEach((btn) => {
          btn.onclick = () => {
            const [secKey, idxStr, oIdxStr] = String(btn.getAttribute('data-q-del-opt') || '').split(':');
            const q = d.sections[secKey]?.questions?.[Number(idxStr)];
            const oIdx = Number(oIdxStr);
            if (q && Array.isArray(q.options) && q.options.length > 2) {
              q.options.splice(oIdx, 1);
              if (q.correctOptionIndex >= q.options.length) q.correctOptionIndex = q.options.length - 1;
              render();
            }
          };
        });

        // Top Choice Bank events
        root.querySelectorAll('[data-bank-opt-text]').forEach((el) => {
          el.oninput = (e) => {
            const [secKey, idxStr, oIdxStr] = String(el.getAttribute('data-bank-opt-text') || '').split(':');
            const q = d.sections[secKey]?.questions?.[Number(idxStr)];
            const oIdx = Number(oIdxStr);
            if (q && Array.isArray(q.topChoices)) {
              q.topChoices[oIdx] = { ...normalizeOptionObj(q.topChoices[oIdx]), text: e.target.value };
            }
          };
        });
        root.querySelectorAll('[data-bank-opt-img]').forEach((input) => {
          input.onchange = async () => {
            const [secKey, idxStr, oIdxStr] = String(input.getAttribute('data-bank-opt-img') || '').split(':');
            const idx = Number(idxStr);
            const oIdx = Number(oIdxStr);
            const file = input.files && input.files[0];
            if (!file) return;
            try {
              const url = await uploadMediaFile(file, `bank_${secKey}_${idx}_${oIdx}`);
              const q = d.sections[secKey]?.questions?.[idx];
              if (q && Array.isArray(q.topChoices) && url) {
                q.topChoices[oIdx] = { ...normalizeOptionObj(q.topChoices[oIdx]), imageUrl: url };
                notify(`Top Choice ${String.fromCharCode(65 + oIdx)} image uploaded.`, false);
              }
            } catch (err) {
              notify(err.message || 'Choice image upload failed.', true);
            }
            render();
          };
        });
        root.querySelectorAll('[data-bank-opt-clear]').forEach((btn) => {
          btn.onclick = () => {
            const [secKey, idxStr, oIdxStr] = String(btn.getAttribute('data-bank-opt-clear') || '').split(':');
            const q = d.sections[secKey]?.questions?.[Number(idxStr)];
            const oIdx = Number(oIdxStr);
            if (q && Array.isArray(q.topChoices)) {
              q.topChoices[oIdx] = { ...normalizeOptionObj(q.topChoices[oIdx]), imageUrl: '' };
              render();
            }
          };
        });
        root.querySelectorAll('[data-bank-add-opt]').forEach((btn) => {
          btn.onclick = () => {
            const [secKey, idxStr] = String(btn.getAttribute('data-bank-add-opt') || '').split(':');
            const q = d.sections[secKey]?.questions?.[Number(idxStr)];
            if (q && Array.isArray(q.topChoices) && q.topChoices.length < 10) {
              q.topChoices.push({ text: '', imageUrl: '' });
              render();
            }
          };
        });
        root.querySelectorAll('[data-bank-del-opt]').forEach((btn) => {
          btn.onclick = () => {
            const [secKey, idxStr, oIdxStr] = String(btn.getAttribute('data-bank-del-opt') || '').split(':');
            const q = d.sections[secKey]?.questions?.[Number(idxStr)];
            const oIdx = Number(oIdxStr);
            if (q && Array.isArray(q.topChoices) && q.topChoices.length > 2) {
              q.topChoices.splice(oIdx, 1);
              (q.subQuestions || []).forEach((sub) => {
                if (sub.correctOptionIndex >= q.topChoices.length) sub.correctOptionIndex = q.topChoices.length - 1;
              });
              render();
            }
          };
        });

        // Sub-question events inside Top Choice Bank
        root.querySelectorAll('[data-sub-add]').forEach((btn) => {
          btn.onclick = () => {
            const [secKey, idxStr] = String(btn.getAttribute('data-sub-add') || '').split(':');
            const q = d.sections[secKey]?.questions?.[Number(idxStr)];
            if (q && Array.isArray(q.subQuestions) && q.subQuestions.length < 20) {
              q.subQuestions.push(createEmptySubQuestion(secKey));
              render();
            }
          };
        });
        root.querySelectorAll('[data-sub-move]').forEach((btn) => {
          btn.onclick = () => {
            const [secKey, idxStr, sIdxStr, deltaStr] = String(btn.getAttribute('data-sub-move') || '').split(':');
            const q = d.sections[secKey]?.questions?.[Number(idxStr)];
            const sIdx = Number(sIdxStr);
            const target = sIdx + Number(deltaStr);
            if (!q || !Array.isArray(q.subQuestions) || target < 0 || target >= q.subQuestions.length) return;
            const tmp = q.subQuestions[sIdx];
            q.subQuestions[sIdx] = q.subQuestions[target];
            q.subQuestions[target] = tmp;
            render();
          };
        });
        root.querySelectorAll('[data-sub-remove]').forEach((btn) => {
          btn.onclick = () => {
            const [secKey, idxStr, sIdxStr] = String(btn.getAttribute('data-sub-remove') || '').split(':');
            const q = d.sections[secKey]?.questions?.[Number(idxStr)];
            if (q && Array.isArray(q.subQuestions) && q.subQuestions.length > 1) {
              q.subQuestions.splice(Number(sIdxStr), 1);
              render();
            }
          };
        });
        root.querySelectorAll('[data-sub-field]').forEach((el) => {
          const field = el.getAttribute('data-sub-field');
          const secKey = el.getAttribute('data-sec');
          const idx = Number(el.getAttribute('data-idx'));
          const sIdx = Number(el.getAttribute('data-subidx'));
          const handler = (e) => {
            const sub = d.sections[secKey]?.questions?.[idx]?.subQuestions?.[sIdx];
            if (!sub) return;
            const val = e.target.value;
            if (field === 'points') sub.points = Math.max(0.5, Math.min(100, Number(val) || 1));
            else if (field === 'correctOptionIndex') sub.correctOptionIndex = Math.max(0, Math.round(Number(val) || 0));
            else if (field === 'maxReplays') sub.maxReplays = Math.max(0, Math.round(Number(val) || 0));
            else sub[field] = val;
          };
          el.oninput = handler;
          if (el.tagName === 'SELECT') el.onchange = handler;
        });
        root.querySelectorAll('[data-sub-prompt-img]').forEach((input) => {
          input.onchange = async () => {
            const [secKey, idxStr, sIdxStr] = String(input.getAttribute('data-sub-prompt-img') || '').split(':');
            const idx = Number(idxStr);
            const sIdx = Number(sIdxStr);
            const file = input.files && input.files[0];
            if (!file) return;
            try {
              const url = await uploadMediaFile(file, `sub_pimg_${secKey}_${idx}_${sIdx}`);
              const sub = d.sections[secKey]?.questions?.[idx]?.subQuestions?.[sIdx];
              if (sub && url) {
                sub.promptImageUrl = url;
                notify('Sub-question image uploaded.', false);
              }
            } catch (err) {
              notify(err.message || 'Image upload failed.', true);
            }
            render();
          };
        });
        root.querySelectorAll('[data-sub-prompt-img-clear]').forEach((btn) => {
          btn.onclick = () => {
            const [secKey, idxStr, sIdxStr] = String(btn.getAttribute('data-sub-prompt-img-clear') || '').split(':');
            const sub = d.sections[secKey]?.questions?.[Number(idxStr)]?.subQuestions?.[Number(sIdxStr)];
            if (sub) { sub.promptImageUrl = ''; render(); }
          };
        });

        // Audio upload & TTS preview (top-level and sub-question)
        root.querySelectorAll('[data-q-audio-upload]').forEach((input) => {
          input.onchange = async () => {
            const idx = Number(input.getAttribute('data-q-audio-upload'));
            const file = input.files && input.files[0];
            if (!file) return;
            try {
              const url = await uploadMediaFile(file, `audio_q_${idx}`);
              const q = d.sections.listening.questions[idx];
              if (q && url) {
                q.audioUrl = url;
                notify('Listening audio uploaded.', false);
              }
            } catch (err) {
              notify(err.message || 'Audio upload failed.', true);
            }
            render();
          };
        });
        root.querySelectorAll('[data-sub-audio-upload]').forEach((input) => {
          input.onchange = async () => {
            const [idxStr, sIdxStr] = String(input.getAttribute('data-sub-audio-upload') || '').split(':');
            const idx = Number(idxStr);
            const sIdx = Number(sIdxStr);
            const file = input.files && input.files[0];
            if (!file) return;
            try {
              const url = await uploadMediaFile(file, `audio_sub_${idx}_${sIdx}`);
              const sub = d.sections.listening.questions[idx]?.subQuestions?.[sIdx];
              if (sub && url) {
                sub.audioUrl = url;
                notify('Sub-question audio uploaded.', false);
              }
            } catch (err) {
              notify(err.message || 'Audio upload failed.', true);
            }
            render();
          };
        });
        root.querySelectorAll('[data-q-tts-test]').forEach((btn) => {
          btn.onclick = () => {
            const idx = Number(btn.getAttribute('data-q-tts-test'));
            const q = d.sections.listening.questions[idx];
            if (q && q.ttsText) speakPreviewMandarin(q.ttsText);
          };
        });
        root.querySelectorAll('[data-sub-tts-test]').forEach((btn) => {
          btn.onclick = () => {
            const [idxStr, sIdxStr] = String(btn.getAttribute('data-sub-tts-test') || '').split(':');
            const sub = d.sections.listening.questions[Number(idxStr)]?.subQuestions?.[Number(sIdxStr)];
            if (sub && sub.ttsText) speakPreviewMandarin(sub.ttsText);
          };
        });
      }

      // Submissions list events
      const subSearch = root.querySelector('#memSubSearch');
      if (subSearch) {
        subSearch.oninput = (e) => {
          const pos = e.target.selectionStart;
          state.subSearch = e.target.value || '';
          render();
          const nextEl = state.container?.querySelector('#memSubSearch');
          if (nextEl) {
            nextEl.focus();
            try { nextEl.setSelectionRange(pos, pos); } catch (_) {}
          }
        };
      }
      const subExamSel = root.querySelector('#memSubExamFilter');
      if (subExamSel) {
        subExamSel.onchange = (e) => {
          state.subExamFilter = e.target.value || 'all';
          void loadAttempts(state.subExamFilter);
        };
      }
      const subStatusSel = root.querySelector('#memSubStatusFilter');
      if (subStatusSel) {
        subStatusSel.onchange = (e) => {
          state.subStatusFilter = e.target.value || 'all';
          render();
        };
      }
      root.querySelectorAll('[data-open-attempt]').forEach((btn) => {
        btn.onclick = () => {
          const id = btn.getAttribute('data-open-attempt');
          const att = state.attempts.find((x) => x.id === id);
          if (att) openAttemptGrader(att);
        };
      });

      // Grade attempt events
      const gradeBack = root.querySelector('#memGradeBack');
      if (gradeBack) {
        gradeBack.onclick = () => { state.view = 'submissions'; state.activeAttempt = null; render(); };
      }
      const btnSaveGrades = root.querySelector('#memBtnSaveGrades');
      if (btnSaveGrades) btnSaveGrades.onclick = () => void saveManualGrades();

      const btnAiGrade = root.querySelector('#memBtnRunAiGrade');
      if (btnAiGrade) btnAiGrade.onclick = () => void triggerAiGradeForAttempt();

      const sumNote = root.querySelector('#memTeacherSummaryNote');
      if (sumNote) {
        sumNote.oninput = (e) => { state.summaryNoteDraft = e.target.value; };
      }
      root.querySelectorAll('[data-grade-score]').forEach((el) => {
        el.oninput = (e) => {
          const qid = el.getAttribute('data-grade-score');
          if (!state.gradeDrafts[qid]) state.gradeDrafts[qid] = { score: 0, teacherFeedback: '' };
          state.gradeDrafts[qid].score = e.target.value;
        };
      });
      root.querySelectorAll('[data-grade-fb]').forEach((el) => {
        el.oninput = (e) => {
          const qid = el.getAttribute('data-grade-fb');
          if (!state.gradeDrafts[qid]) state.gradeDrafts[qid] = { score: 0, teacherFeedback: '' };
          state.gradeDrafts[qid].teacherFeedback = e.target.value;
        };
      });
    }

    function render() {
      if (!state.container) return;
      let bodyHtml = '';
      if (state.view === 'editor') bodyHtml = renderEditorView();
      else if (state.view === 'submissions') bodyHtml = renderSubmissionsView();
      else if (state.view === 'grade_attempt') bodyHtml = renderGradeAttemptView();
      else bodyHtml = renderPapersView();

      state.container.innerHTML = `<div class="mem-root">${renderHeaderBar()}${bodyHtml}</div>`;
      bindEvents();
    }

    return {
      mount(container) {
        state.container = container;
        if (state.exams.length === 0) {
          const cached = readMockExamsCache();
          if (cached && cached.exams.length > 0) {
            state.exams = cached.exams;
            if (Array.isArray(cached.availableCourses) && cached.availableCourses.length > 0) {
              state.availableCourses = cached.availableCourses;
            }
            state.fetchedAt = Number(cached.fetchedAt) || 0;
          }
        }
        render();
        if (typeof opts.onCountChange === 'function' && state.exams.length > 0) {
          const pendingTotal = state.exams.reduce((a, ex) => a + (Number(ex.pendingGradingCount) || 0), 0);
          opts.onCountChange(state.exams.length, pendingTotal);
        }
        if (state.exams.length === 0 && !state.loading) {
          void loadExams(false, true);
        } else if (!state.refreshing) {
          void loadExams(false, false);
        }
      },
      reload() {
        void loadExams(false, true);
      }
    };
  }

  window.LinguaMockExamManager = {
    create: createManager
  };
})();
