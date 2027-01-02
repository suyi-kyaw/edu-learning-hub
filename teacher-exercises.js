/**
 * Teacher Portal — Batch-Scoped Extra Exercises & Student Answers / Open-Answer Grading
 * Reuses JiedeEdu's exact Listening, Reading, Writing, and Speaking exercise formats.
 */
(function () {
  'use strict';

  function esc(val) {
    return String(val == null ? '' : val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function normKey(val) {
    return String(val || '').trim().toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '');
  }

  function sameLesson(a, b) {
    const na = normKey(a);
    const nb = normKey(b);
    if (!na || !nb) return false;
    return na === nb || na === `lesson${nb}` || nb === `lesson${na}`;
  }

  function fmtDate(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toLocaleString(undefined, { month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  }

  function skillLabel(s) {
    const k = String(s || '').toLowerCase();
    if (k === 'listening') return 'Listening';
    if (k === 'reading') return 'Reading';
    if (k === 'writing') return 'Writing';
    if (k === 'speaking' || k === 'pronunciation') return 'Speaking';
    return 'Reading';
  }

  const SKILL_TYPES = {
    listening: [
      { value: 'listening', label: 'Question + Audio Line + Text Options (A–E)' },
      { value: 'listening-image-choice', label: 'Question + Audio Line + Image Options (A–E)' },
      { value: 'listening-shared-image', label: 'Shared Top Images (A–E) + Listening Questions' },
      { value: 'open-response', label: 'Open Listening Answer (Manual Grade)' }
    ],
    reading: [
      { value: 'multiple-choice', label: 'Multiple Choice (Text)' },
      { value: 'image-choice', label: 'Image Choice (Per Question)' },
      { value: 'shared-image-match', label: 'Shared Top Bank (Images or Text)' },
      { value: 'shared-text-match', label: 'Shared Top Text Bank (Words / Sentences)' },
      { value: 'fill-blank', label: 'Fill in Blank' },
      { value: 'open-response', label: 'Open Reading Response (Manual Grade)' }
    ],
    writing: [
      { value: 'pinyin-write', label: 'Fill in Blank / Pinyin to Characters' },
      { value: 'sentence-translate', label: 'Translate the Sentence (Exact + AI + Teacher Override)' },
      { value: 'question-from-answer', label: 'Write the questions for the given answers. (Exact + AI + Teacher Override)' },
      { value: 'describe-picture', label: 'Describe the pictures. (Exact + AI + Teacher Override)' },
      { value: 'component-match', label: 'Component Assembly' },
      { value: 'open-response', label: 'Open Writing Prompt (Manual Grade)' }
    ],
    speaking: [
      { value: 'pronunciation', label: 'Pronunciation Check Line' },
      { value: 'speak-make-sentence', label: 'Make sentences with the following words (Recorded Audio + AI + Teacher Override)' },
      { value: 'open-response', label: 'Open Speaking Prompt (Manual Grade)' }
    ]
  };

  function typeLabel(t) {
    const all = Object.values(SKILL_TYPES).flat();
    const hit = all.find((x) => x.value === t);
    return hit ? hit.label : String(t || 'Exercise');
  }

  function statusLabel(s) {
    if (s === 'pending_review') return 'Pending Grade';
    if (s === 'graded') return 'Teacher Override';
    return 'Auto / AI Checked';
  }

  function verdictLabel(v) {
    const k = String(v || '').trim().toLowerCase();
    if (k === 'correct') return 'Correct';
    if (k === 'partially_correct') return 'Partially Correct';
    if (k === 'incorrect') return 'Incorrect';
    if (k === 'pending') return 'Pending Review';
    return '';
  }

  function gradingSourceLabel(src) {
    const k = String(src || '').trim().toLowerCase();
    if (k === 'exact_match') return 'Exact Match';
    if (k === 'ai_graded') return 'AI Graded';
    if (k === 'ai_override') return 'AI Override';
    if (k === 'teacher_override') return 'Teacher Override';
    if (k === 'pending_teacher') return 'Pending Teacher Review';
    return '';
  }

  function resolveMediaUrl(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    if (/^https?:\/\//i.test(s) || /^data:/i.test(s) || s.startsWith('/')) return s;
    if (window.LinguaBackend && typeof window.LinguaBackend.resolveAssetUrl === 'function') {
      return window.LinguaBackend.resolveAssetUrl(s);
    }
    return s;
  }

  function speakPreview(text) {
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

  async function requestJson(ctx, path, opts) {
    const hdrs = (typeof ctx.getAuthHeaders === 'function' ? await ctx.getAuthHeaders() : {}) || {};
    const mergedHeaders = { ...hdrs, ...(opts && opts.headers ? opts.headers : {}) };
    if (opts && opts.body && !mergedHeaders['Content-Type']) {
      mergedHeaders['Content-Type'] = 'application/json';
    }
    const init = {
      method: (opts && opts.method) || 'GET',
      headers: mergedHeaders,
      body: opts && opts.body ? opts.body : undefined,
      cache: 'no-store'
    };
    const backend = window.LinguaBackend;
    if (backend && typeof backend.fetchApiWithFailover === 'function') {
      const timeoutMs = opts && Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 20000;
      const attempt = await backend.fetchApiWithFailover(path, init, { retries: 0, timeoutMs });
      const data = (attempt && attempt.parsed && attempt.parsed.data) || {};
      if (!attempt || !attempt.res || !attempt.res.ok) {
        const st = attempt && attempt.res ? attempt.res.status : 'network';
        const rawErr = String(data.error || '').trim();
        if (st === 404 && (!rawErr || /^not found$/i.test(rawErr))) {
          throw new Error('Extra Exercises API is not live on this server yet. Restart the preview server or deploy the latest Cloudflare Worker update.');
        }
        throw new Error(rawErr || `Request failed (${st})`);
      }
      return data;
    }
    const base = (typeof ctx.getApiBase === 'function' ? String(ctx.getApiBase() || '') : '').replace(/\/+$/, '');
    const res = await fetch(`${base}${path}`, init);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const rawErr = String(data.error || '').trim();
      if (res.status === 404 && (!rawErr || /^not found$/i.test(rawErr))) {
        throw new Error('Extra Exercises API is not live on this server yet. Restart the preview server or deploy the latest Cloudflare Worker update.');
      }
      throw new Error(rawErr || `Request failed (${res.status})`);
    }
    return data;
  }

  async function uploadTeacherMediaFile(ctx, file, kind) {
    const hdrs = (typeof ctx.getAuthHeaders === 'function' ? await ctx.getAuthHeaders() : {}) || {};
    const chunkSize = 512 * 1024;
    const initData = await requestJson(ctx, '/api/teacher/upload-media/init', {
      method: 'POST',
      headers: hdrs,
      body: JSON.stringify({
        filename: file.name || `upload_${Date.now()}`,
        mimeType: file.type || (kind === 'audio' ? 'audio/mpeg' : 'image/png'),
        mediaType: kind || 'image',
        sizeBytes: file.size
      })
    });
    const uploadId = initData.uploadId || initData.id;
    if (!uploadId) throw new Error('Could not initialize media upload.');
    const totalChunks = Math.max(1, Math.ceil(file.size / chunkSize));
    for (let i = 0; i < totalChunks; i++) {
      const slice = file.slice(i * chunkSize, Math.min(file.size, (i + 1) * chunkSize));
      const b64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const out = String(reader.result || '');
          const idx = out.indexOf(',');
          resolve(idx >= 0 ? out.slice(idx + 1) : out);
        };
        reader.onerror = () => reject(new Error('Failed reading file chunk.'));
        reader.readAsDataURL(slice);
      });
      await requestJson(ctx, '/api/teacher/upload-media/chunk', {
        method: 'POST',
        headers: hdrs,
        body: JSON.stringify({ uploadId, mediaId: initData.mediaId || uploadId, chunkIndex: i, dataBase64: b64 })
      });
    }
    const doneData = await requestJson(ctx, '/api/teacher/upload-media/complete', {
      method: 'POST',
      headers: hdrs,
      body: JSON.stringify({ uploadId, mediaId: initData.mediaId || uploadId })
    });
    return String(doneData.url || doneData.mediaUrl || doneData.path || '').trim();
  }

  function toast(ctx, msg, type) {
    if (ctx && typeof ctx.showToast === 'function') ctx.showToast(msg, type || 'success');
  }

  function getAssignedBatches(ctx) {
    const all = typeof ctx.getBatches === 'function' ? ctx.getBatches() || [] : [];
    return all.filter(Boolean);
  }

  function getLessonsForBatch(ctx, batch) {
    const allLessons = typeof ctx.getLessons === 'function' ? ctx.getLessons() || [] : [];
    if (!batch) return allLessons;
    const bLessonId = String(batch.lessonId || '').trim();
    if (bLessonId) {
      const exact = allLessons.filter((l) => sameLesson(l.id, bLessonId));
      if (exact.length > 0) return exact;
      return [{ id: bLessonId, title: batch.lessonTitle || bLessonId, course: batch.courseLevel || 'HSK 2' }];
    }
    const bCourse = normKey(batch.courseLevel || '');
    if (!bCourse) return allLessons;
    const matched = allLessons.filter((l) => normKey(l.course || l.level || '') === bCourse);
    return matched.length > 0 ? matched : allLessons;
  }

  function isChineseBatchOrLesson(batch, lesson) {
    const subj = String((lesson && (lesson.subject || lesson.subjectId)) || (batch && batch.subject) || '').trim().toLowerCase();
    if (subj === 'chinese') return true;
    if (subj === 'english') return false;
    const label = [
      batch && batch.courseLevel,
      batch && batch.name,
      lesson && lesson.course,
      lesson && lesson.level,
      lesson && lesson.id
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    if (/\benglish\b/.test(label)) return false;
    return /\b(hsk|yct|chinese|mandarin|hanzi|pinyin|adult-basics|adultbasics)\b|中文|汉语/.test(label);
  }

  function createBlankDraft(batchId, lessonId, skill, nextOrder) {
    const sk = SKILL_TYPES[skill] ? skill : 'reading';
    const defType = SKILL_TYPES[sk][0].value;
    return {
      id: '',
      batchId: batchId || '',
      lessonId: lessonId || '',
      skill: sk,
      type: defType,
      groupId: '',
      groupTitle: '',
      orderNum: nextOrder || 1,
      showInLessonPage: true,
      isOpenAnswer: defType === 'open-response',
      maxPoints: defType === 'open-response' ? 10 : 1,
      rubricHint: '',
      question: '',
      pinyin: '',
      audioUrl: '',
      audioText: '',
      audioVoice: 'female',
      imageUrl: '',
      videoUrl: '',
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
      correctAnswer: '',
      explanation: '',
      components: '',
      targetText: '',
      meaning: '',
      coachTip: ''
    };
  }

  // --- Shared State ---
  const exState = {
    batchId: '',
    lessonId: '',
    skill: 'listening',
    items: [],
    loading: false,
    saving: false,
    uploadingField: '',
    error: '',
    draft: null,
    confirmDeleteId: ''
  };

  const ansState = {
    batchFilter: 'all',
    lessonFilter: 'all',
    skillFilter: 'all',
    sourceFilter: 'all',
    statusFilter: 'all',
    search: '',
    submissions: [],
    stats: { total: 0, pendingReview: 0, graded: 0, autoGraded: 0, averageScorePct: 0 },
    selectedId: '',
    scoreDraft: '',
    scorePctDraft: '',
    verdictDraft: '',
    feedbackDraft: '',
    loading: false,
    saving: false,
    aiGrading: false,
    error: '',
    loadedOnce: false
  };

  // --- 1. Extra Exercises Tab ---
  function mountExtraExercises(container, ctx) {
    if (!container) return;
    const batches = getAssignedBatches(ctx);

    if (!exState.batchId && batches.length > 0) {
      exState.batchId = String(batches[0].batchId || '');
    } else if (exState.batchId && !batches.some((b) => String(b.batchId) === exState.batchId)) {
      exState.batchId = batches[0] ? String(batches[0].batchId || '') : '';
    }
    const activeBatch = batches.find((b) => String(b.batchId) === exState.batchId) || null;
    const batchLessons = getLessonsForBatch(ctx, activeBatch);
    if (!exState.lessonId && batchLessons.length > 0) {
      exState.lessonId = String(batchLessons[0].id || '');
    } else if (exState.lessonId && batchLessons.length > 0 && !batchLessons.some((l) => sameLesson(l.id, exState.lessonId))) {
      exState.lessonId = String(batchLessons[0].id || '');
    }

    async function loadExtraExercises() {
      if (!exState.batchId) {
        exState.items = [];
        render();
        return;
      }
      exState.loading = true;
      exState.error = '';
      render();
      try {
        const qs = new URLSearchParams({ batchId: exState.batchId });
        if (exState.lessonId) qs.set('lessonId', exState.lessonId);
        const data = await requestJson(ctx, `/api/teacher/extra-exercises?${qs.toString()}`);
        exState.items = Array.isArray(data.exercises) ? data.exercises : [];
      } catch (err) {
        exState.error = err.message || 'Could not load extra exercises.';
      } finally {
        exState.loading = false;
        render();
      }
    }

    function renderEditorHtml(d) {
      const sk = d.skill || exState.skill;
      const currentLesson = batchLessons.find((l) => sameLesson(l.id, d.lessonId)) || null;
      const isChineseCtx = isChineseBatchOrLesson(activeBatch, currentLesson);
      const types = (SKILL_TYPES[sk] || SKILL_TYPES.reading).filter(
        (t) => !(t.value === 'question-from-answer' && isChineseCtx && d.type !== 'question-from-answer')
      );
      const isShared = d.type === 'listening-shared-image' || d.type === 'shared-image-match' || d.type === 'shared-text-match';
      const isImgOpts = d.type === 'listening-image-choice' || d.type === 'listening-shared-image' || d.type === 'image-choice' || d.type === 'shared-image-match';
      const isChoice = isImgOpts || d.type === 'listening' || d.type === 'multiple-choice' || d.type === 'shared-text-match';
      const isListening = sk === 'listening';
      const isPron = d.type === 'pronunciation';
      const isComp = d.type === 'component-match';
      const isTranslate = d.type === 'sentence-translate';
      const isQfa = d.type === 'question-from-answer';
      const isDescribePic = d.type === 'describe-picture';
      const isSpeakMakeSent = d.type === 'speak-make-sentence';
      const isAiWriting = isTranslate || isQfa || isDescribePic;
      const isAiGraded = isAiWriting || isSpeakMakeSent;
      const isFill = d.type === 'fill-blank' || d.type === 'pinyin-write' || d.type === 'write-hanzi';
      const isOpen = !isAiGraded && Boolean(d.isOpenAnswer || d.type === 'open-response');

      return `
        <div class="tex-editor-card">
          <div class="tex-editor-head">
            <div>
              <h3>${d.id ? 'Edit Extra Exercise' : 'Add Extra Exercise'}</h3>
              <p class="tex-muted-line">
                ${esc(activeBatch ? activeBatch.name : '')} · ${esc(currentLesson?.title || d.lessonId)} · ${esc(skillLabel(sk))}
              </p>
            </div>
            <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" id="texCancelEdit">Cancel</button>
          </div>

          <div class="tex-form-grid">
            <label class="tex-field tex-span-2">
              <span>Exercise Format</span>
              <select class="teacher-select" id="texTypeSel">
                ${types.map((t) => `<option value="${esc(t.value)}" ${d.type === t.value ? 'selected' : ''}>${esc(t.label)}</option>`).join('')}
              </select>
            </label>
            <label class="tex-field">
              <span>Display Order</span>
              <input type="number" min="1" max="999" class="teacher-input tex-tabular" id="texOrderInp" value="${esc(d.orderNum || 1)}">
            </label>
            <label class="tex-field">
              <span>Max Points</span>
              <input type="number" min="0.5" max="1000" step="0.5" class="teacher-input tex-tabular" id="texMaxPtsInp" value="${esc(d.maxPoints || (isAiGraded ? 100 : isOpen ? 10 : 1))}">
            </label>
          </div>

          <div class="tex-toggle-strip">
            ${
              isSpeakMakeSent
                ? `<span class="tex-muted-line">Students record their voice making sentence(s) with the target word(s). AI listens to the recording to transcribe and grade, and Teachers can replay and override in Student Answers.</span>`
                : isDescribePic
                ? `<span class="tex-muted-line">Students view the picture (plus optional keywords/prompt) and write a sentence. Exact match is checked first, then AI grades, and Teachers can override in Student Answers.</span>`
                : isQfa
                ? `<span class="tex-muted-line">Students see the Given Answer and write the matching question in a blank input. Exact match is checked first, then AI grades, and Teachers can override in Student Answers.</span>`
                : isTranslate
                ? `<span class="tex-muted-line">Exact match is checked first, then AI grades near-matches on submit. Both AI and Teachers can override the grade in Student Answers.</span>`
                : `<label class="tex-check-label">
                     <input type="checkbox" id="texOpenChk" ${isOpen ? 'checked' : ''} ${d.type === 'open-response' ? 'disabled' : ''}>
                     <span>Open answer (requires manual teacher score &amp; feedback)</span>
                   </label>`
            }
            <label class="tex-check-label">
              <input type="checkbox" id="texVisibleChk" ${d.showInLessonPage !== false ? 'checked' : ''}>
              <span>Show to students in this batch</span>
            </label>
          </div>

          ${
            isShared
              ? `
                <div class="tex-form-grid">
                  <label class="tex-field">
                    <span>Shared Bank Group ID</span>
                    <input type="text" class="teacher-input" id="texGroupIdInp" placeholder="e.g. part-1" value="${esc(d.groupId || '')}">
                  </label>
                  <label class="tex-field">
                    <span>Shared Bank Heading</span>
                    <input type="text" class="teacher-input" id="texGroupTitleInp" placeholder="e.g. Match pictures A–E" value="${esc(d.groupTitle || '')}">
                  </label>
                </div>
              `
              : ''
          }

          ${
            isPron
              ? `
                <div class="tex-form-grid">
                  <label class="tex-field">
                    <span>Target Chinese Text</span>
                    <input type="text" class="teacher-input" id="texTargetTextInp" placeholder="e.g. 今天天气很好。" value="${esc(d.targetText || d.question || '')}">
                  </label>
                  <label class="tex-field">
                    <span>Pinyin</span>
                    <input type="text" class="teacher-input" id="texPinyinInp" placeholder="e.g. Jīntiān tiānqì hěn hǎo." value="${esc(d.pinyin || '')}">
                  </label>
                  <label class="tex-field">
                    <span>English Meaning</span>
                    <input type="text" class="teacher-input" id="texMeaningInp" placeholder="e.g. Today's weather is very good." value="${esc(d.meaning || '')}">
                  </label>
                  <label class="tex-field">
                    <span>Coach Tip / Focus</span>
                    <input type="text" class="teacher-input" id="texCoachTipInp" placeholder="e.g. Watch 3rd tone sandhi" value="${esc(d.coachTip || '')}">
                  </label>
                </div>
              `
              : isTranslate
              ? `
                <div class="tex-form-grid">
                  <label class="tex-field tex-span-2">
                    <span>Source Sentence (Any Language: Myanmar, Chinese, etc.) *</span>
                    <textarea rows="2" class="teacher-input" id="texQuestionInp" placeholder="e.g. ကျွန်တော် နေ့တိုင်း အင်္ဂလိပ်စာ လေ့လာပါတယ်။  or  我每天学习英语。">${esc(d.question || '')}</textarea>
                  </label>
                  <label class="tex-field tex-span-2">
                    <span>Reference English Answer * (Required)</span>
                    <input type="text" class="teacher-input" id="texCorrectInp" value="${esc(d.correctAnswer || '')}" placeholder="e.g. I study English every day.">
                  </label>
                  <label class="tex-field">
                    <span>Other Accepted Translations (optional, separate with |)</span>
                    <input type="text" class="teacher-input" data-tex-opt="optionA" value="${esc(d.optionA || '')}" placeholder="e.g. I learn English every day. | I practice English daily.">
                  </label>
                  <label class="tex-field">
                    <span>Optional Faint Hint / Vocab Cue</span>
                    <input type="text" class="teacher-input" id="texRubricInp" value="${esc(d.rubricHint || '')}" placeholder="e.g. Use Present Simple: study / every day">
                  </label>
                  <label class="tex-field">
                    <span>Explanation / Grammar Note (optional)</span>
                    <input type="text" class="teacher-input" id="texExplanationInp" value="${esc(d.explanation || '')}" placeholder="Shown after student checks their translation">
                  </label>
                  <label class="tex-field">
                    <span>Prompt Image URL (optional)</span>
                    <div class="tex-inline-upload">
                      <input type="text" class="teacher-input" id="texImageUrlInp" value="${esc(d.imageUrl || '')}" placeholder="Paste URL or upload">
                      <label class="teacher-btn teacher-btn-secondary teacher-btn-sm tex-file-btn">
                        ${exState.uploadingField === 'imageUrl' ? 'Uploading…' : 'Upload'}
                        <input type="file" accept="image/*" hidden data-tex-upload="imageUrl" data-tex-kind="image">
                      </label>
                    </div>
                  </label>
                </div>
              `
              : isQfa
              ? `
                <div class="tex-form-grid">
                  <label class="tex-field tex-span-2">
                    <span>Given Answer (Prompt shown to Student) *</span>
                    <textarea rows="2" class="teacher-input" id="texQuestionInp" placeholder="e.g. I live in Yangon.  or  Yes, she speaks English.">${esc(d.question || '')}</textarea>
                  </label>
                  <label class="tex-field tex-span-2">
                    <span>Reference Expected Question (optional — exact match checked first, then AI &amp; Teacher review)</span>
                    <input type="text" class="teacher-input" id="texCorrectInp" value="${esc(d.correctAnswer || '')}" placeholder="e.g. Where do you live?  or  Does she speak English?">
                  </label>
                  <label class="tex-field tex-span-2">
                    <span>Other Accepted Questions (optional, separate with |)</span>
                    <input type="text" class="teacher-input" data-tex-opt="optionA" value="${esc(d.optionA || '')}" placeholder="e.g. Where are you living? | Which city do you live in?">
                  </label>
                  <label class="tex-field">
                    <span>Explanation / Grammar Note (optional)</span>
                    <input type="text" class="teacher-input" id="texExplanationInp" value="${esc(d.explanation || '')}" placeholder="Shown after student checks their question">
                  </label>
                  <label class="tex-field">
                    <span>Prompt Image URL (optional)</span>
                    <div class="tex-inline-upload">
                      <input type="text" class="teacher-input" id="texImageUrlInp" value="${esc(d.imageUrl || '')}" placeholder="Paste URL or upload">
                      <label class="teacher-btn teacher-btn-secondary teacher-btn-sm tex-file-btn">
                        ${exState.uploadingField === 'imageUrl' ? 'Uploading…' : 'Upload'}
                        <input type="file" accept="image/*" hidden data-tex-upload="imageUrl" data-tex-kind="image">
                      </label>
                    </div>
                  </label>
                </div>
              `
              : isDescribePic
              ? `
                <div class="tex-form-grid">
                  <label class="tex-field tex-span-2">
                    <span>Picture * (Upload an image or paste URL)</span>
                    <div class="tex-inline-upload">
                      <input type="text" class="teacher-input" id="texImageUrlInp" value="${esc(d.imageUrl || '')}" placeholder="Upload picture or paste image URL…">
                      <label class="teacher-btn teacher-btn-primary teacher-btn-sm tex-file-btn">
                        ${exState.uploadingField === 'imageUrl' ? 'Uploading…' : 'Upload Image'}
                        <input type="file" accept="image/*" hidden data-tex-upload="imageUrl" data-tex-kind="image">
                      </label>
                    </div>
                    ${
                      String(d.imageUrl || '').trim()
                        ? `<div class="tex-pic-preview-box"><img src="${esc(resolveMediaUrl(d.imageUrl))}" alt="Picture preview" class="tex-pic-preview-img" /></div>`
                        : ''
                    }
                  </label>
                  <label class="tex-field tex-span-2">
                    <span>Optional Keywords / Prompt (may be left blank)</span>
                    <input type="text" class="teacher-input" id="texQuestionInp" value="${esc(d.question || '')}" placeholder="${isChineseCtx ? 'Optional: e.g. 公园 / 跑步 / 早上' : 'Optional: e.g. boy / ride a bike / park'}">
                  </label>
                  <label class="tex-field tex-span-2">
                    <span>Model Answer Sentence * (Required)</span>
                    <textarea rows="2" class="teacher-input" id="texCorrectInp" placeholder="${isChineseCtx ? 'e.g. 他每天早上在公园跑步。' : 'e.g. The boy is riding a bike in the park.'}">${esc(d.correctAnswer || '')}</textarea>
                  </label>
                  <label class="tex-field">
                    <span>Other Accepted Sentences (optional, separate with |)</span>
                    <input type="text" class="teacher-input" data-tex-opt="optionA" value="${esc(d.optionA || '')}" placeholder="${isChineseCtx ? 'e.g. 一个男人在公园跑步。 | 他正在跑步。' : 'e.g. A boy is cycling in the park.'}">
                  </label>
                  <label class="tex-field">
                    <span>Explanation / Grammar Note (optional)</span>
                    <input type="text" class="teacher-input" id="texExplanationInp" value="${esc(d.explanation || '')}" placeholder="Shown after student checks their sentence">
                  </label>
                </div>
              `
              : isSpeakMakeSent
              ? `
                <div class="tex-form-grid">
                  <label class="tex-field tex-span-2">
                    <span>Target Word(s) * (Enter 1 word or separate multiple words with commas)</span>
                    <input type="text" class="teacher-input" id="texQuestionInp" value="${esc(d.question || '')}" placeholder="${isChineseCtx ? 'e.g. 跑步   or   公园, 跑步, 早上' : 'e.g. Sing   or   Sing, Teach, Play, Watch'}">
                  </label>
                  <label class="tex-field">
                    <span>Optional Sample Sentence</span>
                    <input type="text" class="teacher-input" id="texCorrectInp" value="${esc(d.correctAnswer || '')}" placeholder="${isChineseCtx ? 'e.g. 我喜欢每天早上在公园跑步。' : 'e.g. I like to sing while I play the guitar.'}">
                  </label>
                  <label class="tex-field">
                    <span>Optional Speaking / Grammar Tip</span>
                    <input type="text" class="teacher-input" id="texExplanationInp" value="${esc(d.explanation || '')}" placeholder="Shown as a helpful cue below the word(s)">
                  </label>
                </div>
              `
              : `
                <div class="tex-form-grid">
                  <label class="tex-field tex-span-2">
                    <span>Question / Prompt *</span>
                    <textarea rows="2" class="teacher-input" id="texQuestionInp" placeholder="Enter question prompt or instruction…">${esc(d.question || '')}</textarea>
                  </label>
                  <label class="tex-field">
                    <span>Pinyin Hint (optional)</span>
                    <input type="text" class="teacher-input" id="texPinyinInp" value="${esc(d.pinyin || '')}" placeholder="Optional pinyin cue">
                  </label>
                  <label class="tex-field">
                    <span>Prompt Image URL (optional)</span>
                    <div class="tex-inline-upload">
                      <input type="text" class="teacher-input" id="texImageUrlInp" value="${esc(d.imageUrl || '')}" placeholder="Paste URL or upload">
                      <label class="teacher-btn teacher-btn-secondary teacher-btn-sm tex-file-btn">
                        ${exState.uploadingField === 'imageUrl' ? 'Uploading…' : 'Upload'}
                        <input type="file" accept="image/*" hidden data-tex-upload="imageUrl" data-tex-kind="image">
                      </label>
                    </div>
                  </label>
                </div>
              `
          }

          ${
            isListening || isPron
              ? `
                <div class="tex-form-grid">
                  <label class="tex-field">
                    <span>Spoken / Audio Script</span>
                    <div class="tex-inline-upload">
                      <input type="text" class="teacher-input" id="texAudioTextInp" value="${esc(d.audioText || '')}" placeholder="Chinese sentence for listening/audio">
                      <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" id="texPreviewTtsBtn">Listen</button>
                    </div>
                  </label>
                  <label class="tex-field">
                    <span>Audio File URL (optional)</span>
                    <div class="tex-inline-upload">
                      <input type="text" class="teacher-input" id="texAudioUrlInp" value="${esc(d.audioUrl || '')}" placeholder="Paste URL or upload MP3">
                      <label class="teacher-btn teacher-btn-secondary teacher-btn-sm tex-file-btn">
                        ${exState.uploadingField === 'audioUrl' ? 'Uploading…' : 'Upload'}
                        <input type="file" accept="audio/*" hidden data-tex-upload="audioUrl" data-tex-kind="audio">
                      </label>
                    </div>
                  </label>
                </div>
              `
              : ''
          }

          ${
            isChoice
              ? `
                <div class="tex-options-grid">
                  ${['A', 'B', 'C', 'D', 'E']
                    .map(
                      (lt) => `
                        <div class="tex-opt-slot">
                          <span class="tex-opt-letter">Option ${lt}</span>
                          <input type="text" class="teacher-input" data-tex-opt="option${lt}" placeholder="Text ${isImgOpts ? '(optional)' : ''}" value="${esc(d[`option${lt}`] || '')}">
                          ${
                            isImgOpts
                              ? `
                                <div class="tex-inline-upload">
                                  <input type="text" class="teacher-input" data-tex-opt="option${lt}Image" placeholder="Image URL" value="${esc(d[`option${lt}Image`] || '')}">
                                  <label class="teacher-btn teacher-btn-secondary teacher-btn-sm tex-file-btn">
                                    ${exState.uploadingField === `option${lt}Image` ? '…' : 'Img'}
                                    <input type="file" accept="image/*" hidden data-tex-upload="option${lt}Image" data-tex-kind="image">
                                  </label>
                                </div>
                              `
                              : ''
                          }
                        </div>
                      `
                    )
                    .join('')}
                </div>
              `
              : ''
          }

          ${
            isComp
              ? `
                <label class="tex-field">
                  <span>Components Pool (separated by / or commas)</span>
                  <input type="text" class="teacher-input" id="texComponentsInp" value="${esc(d.components || '')}" placeholder="e.g. 亻/尔/木/子">
                </label>
              `
              : ''
          }

          ${
            !isAiGraded
              ? `
                <div class="tex-form-grid">
                  ${
                    !isOpen && !isPron
                      ? `
                        <label class="tex-field">
                          <span>${isChoice ? 'Correct Option (A–E or exact text)' : isFill ? 'Accepted Answer (separate multiples with /)' : 'Correct Answer'}</span>
                          <input type="text" class="teacher-input" id="texCorrectInp" value="${esc(d.correctAnswer || '')}" placeholder="${isChoice ? 'e.g. B' : 'e.g. 你好'}">
                        </label>
                      `
                      : ''
                  }
                  <label class="tex-field ${isOpen || isPron ? 'tex-span-2' : ''}">
                    <span>${isOpen ? 'Grading Guide / Rubric Hint (shown to teacher when grading)' : 'Explanation (shown after answer)'}</span>
                    <input type="text" class="teacher-input" id="${isOpen ? 'texRubricInp' : 'texExplanationInp'}" value="${esc(isOpen ? d.rubricHint || '' : d.explanation || '')}" placeholder="${isOpen ? 'Key points or sample answer expected…' : 'Short explanation or note…'}">
                  </label>
                </div>
              `
              : ''
          }

          <div class="tex-editor-footer">
            <button type="button" class="teacher-btn teacher-btn-secondary" id="texCancelEditBottom">Cancel</button>
            <button type="button" class="teacher-btn teacher-btn-primary" id="texSaveBtn" ${exState.saving ? 'disabled' : ''}>
              ${exState.saving ? 'Saving…' : d.id ? 'Save Changes' : 'Add Extra Exercise'}
            </button>
          </div>
        </div>
      `;
    }

    function render() {
      const skillItems = exState.items.filter((it) => String(it.skill) === exState.skill);
      const countBySkill = { listening: 0, reading: 0, writing: 0, speaking: 0 };
      exState.items.forEach((it) => {
        if (countBySkill[it.skill] !== undefined) countBySkill[it.skill]++;
      });

      container.innerHTML = `
        <div class="tex-root">
          <div class="teacher-hero-row">
            <div>
              <h1 class="teacher-hero-title">Extra Exercises</h1>
              <p class="teacher-hero-sub">Add extra Listening, Reading, Writing, and Speaking exercises for your assigned batch lessons. Only students enrolled in the selected batch can see these items.</p>
            </div>
            <div class="tex-head-actions">
              <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" id="texRefreshBtn" ${exState.loading ? 'disabled' : ''}>Refresh</button>
              ${batches.length > 0 && exState.lessonId ? `<button type="button" class="teacher-btn teacher-btn-primary" id="texAddBtn">+ Add ${esc(skillLabel(exState.skill))} Exercise</button>` : ''}
            </div>
          </div>

          ${exState.error ? `<div class="tex-alert is-error" role="alert">${esc(exState.error)}</div>` : ''}

          ${
            batches.length === 0
              ? `<div class="teacher-empty-state">
                   <h2>No assigned batches yet</h2>
                   <p>Once an Administrator assigns you to a class batch and lesson, you can add extra exercises for those students here.</p>
                 </div>`
              : `
                <div class="tex-toolbar">
                  <label class="tex-inline-field">
                    <span>Assigned Batch</span>
                    <select class="teacher-select" id="texBatchSel">
                      ${batches.map((b) => `<option value="${esc(b.batchId)}" ${String(b.batchId) === exState.batchId ? 'selected' : ''}>${esc(b.name)} (${esc(b.courseLevel || 'HSK 2')})</option>`).join('')}
                    </select>
                  </label>
                  <label class="tex-inline-field">
                    <span>Assigned Lesson</span>
                    <select class="teacher-select" id="texLessonSel">
                      ${batchLessons.map((l) => `<option value="${esc(l.id)}" ${sameLesson(l.id, exState.lessonId) ? 'selected' : ''}>${esc(l.title || l.id)}</option>`).join('')}
                    </select>
                  </label>
                  <div class="tex-scope-note">
                    ${activeBatch ? `${Array.isArray(activeBatch.studentUids) ? activeBatch.studentUids.length : 0} enrolled students · Batch only` : ''}
                  </div>
                </div>

                <div class="tex-seg-tabs" role="tablist">
                  ${['listening', 'reading', 'writing', 'speaking']
                    .map(
                      (sk) => `
                        <button type="button" class="tex-seg-btn ${exState.skill === sk ? 'is-active' : ''}" data-tex-skill="${sk}" role="tab" aria-selected="${exState.skill === sk ? 'true' : 'false'}">
                          ${esc(skillLabel(sk))} <span class="tex-tabular">(${countBySkill[sk]})</span>
                        </button>
                      `
                    )
                    .join('')}
                </div>

                ${exState.draft ? renderEditorHtml(exState.draft) : ''}

                ${
                  exState.loading
                    ? `<div class="tex-empty-box">Loading extra exercises…</div>`
                    : skillItems.length === 0
                    ? `<div class="tex-empty-box">
                         <strong>No extra ${esc(skillLabel(exState.skill).toLowerCase())} exercises yet</strong>
                         <p>Add an exercise using the same format as standard lessons, or enable "Open answer" to grade student writing and responses manually.</p>
                       </div>`
                    : `<div class="tex-item-list">
                        ${skillItems
                          .map((it) => {
                            const isPicItem = it.type === 'describe-picture';
                            const prompt =
                              it.question ||
                              it.targetText ||
                              it.audioText ||
                              (isPicItem && it.correctAnswer ? it.correctAnswer : '') ||
                              (isPicItem ? 'Describe the picture' : '(Untitled exercise)');
                            const isDel = exState.confirmDeleteId === it.id;
                            return `
                              <article class="tex-item-row">
                                <div class="tex-item-main">
                                  <div class="tex-item-meta tex-tabular">
                                    <span>#${it.orderNum || it.order || 1}</span>
                                    <span>·</span>
                                    <span>${esc(typeLabel(it.type))}</span>
                                    <span>·</span>
                                    <span>${it.isOpenAnswer ? 'Open answer (manual grade)' : 'Auto-checked'}</span>
                                    <span>·</span>
                                    <span>${esc(it.maxPoints || 1)} pts</span>
                                    <span>·</span>
                                    <span>${it.showInLessonPage ? 'Visible to batch' : 'Hidden draft'}</span>
                                  </div>
                                  ${
                                    isPicItem && String(it.imageUrl || '').trim()
                                      ? `<div class="tex-pic-thumb-wrap" style="margin-top:8px;"><img src="${esc(resolveMediaUrl(it.imageUrl))}" alt="Exercise picture" class="tex-pic-thumb" /></div>`
                                      : ''
                                  }
                                  <div class="tex-item-title">${esc(prompt)}</div>
                                  ${it.pinyin ? `<div class="tex-muted-line">${esc(it.pinyin)}</div>` : ''}
                                  ${it.rubricHint ? `<div class="tex-muted-line">Grading guide: ${esc(it.rubricHint)}</div>` : ''}
                                </div>
                                <div class="tex-item-actions">
                                  <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" data-tex-toggle="${esc(it.id)}">${it.showInLessonPage ? 'Hide' : 'Show'}</button>
                                  <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" data-tex-edit="${esc(it.id)}">Edit</button>
                                  ${
                                    isDel
                                      ? `<button type="button" class="teacher-btn teacher-btn-danger teacher-btn-sm" data-tex-confirm-del="${esc(it.id)}">Confirm Delete</button>
                                         <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" data-tex-cancel-del>Cancel</button>`
                                      : `<button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" data-tex-ask-del="${esc(it.id)}">Delete</button>`
                                  }
                                </div>
                              </article>
                            `;
                          })
                          .join('')}
                      </div>`
                }
              `
          }
        </div>
      `;

      const batchSel = container.querySelector('#texBatchSel');
      if (batchSel) {
        batchSel.onchange = () => {
          exState.batchId = batchSel.value;
          const nextB = batches.find((b) => String(b.batchId) === exState.batchId) || null;
          const nextLessons = getLessonsForBatch(ctx, nextB);
          exState.lessonId = nextLessons[0] ? String(nextLessons[0].id || '') : '';
          exState.draft = null;
          void loadExtraExercises();
        };
      }
      const lessonSel = container.querySelector('#texLessonSel');
      if (lessonSel) {
        lessonSel.onchange = () => {
          exState.lessonId = lessonSel.value;
          exState.draft = null;
          void loadExtraExercises();
        };
      }
      container.querySelectorAll('[data-tex-skill]').forEach((btn) => {
        btn.onclick = () => {
          exState.skill = btn.getAttribute('data-tex-skill') || 'listening';
          exState.draft = null;
          render();
        };
      });
      const refreshBtn = container.querySelector('#texRefreshBtn');
      if (refreshBtn) refreshBtn.onclick = () => void loadExtraExercises();

      const addBtn = container.querySelector('#texAddBtn');
      if (addBtn) {
        addBtn.onclick = () => {
          const nextOrd = exState.items.filter((i) => i.skill === exState.skill).length + 1;
          exState.draft = createBlankDraft(exState.batchId, exState.lessonId, exState.skill, nextOrd);
          render();
        };
      }

      if (exState.draft) {
        const d = exState.draft;
        const syncDraftFields = () => {
          const g = (id) => container.querySelector(id);
          if (g('#texOrderInp')) d.orderNum = Number(g('#texOrderInp').value) || 1;
          if (g('#texMaxPtsInp')) d.maxPoints = Number(g('#texMaxPtsInp').value) || 1;
          if (g('#texOpenChk')) d.isOpenAnswer = g('#texOpenChk').checked || d.type === 'open-response';
          if (g('#texVisibleChk')) d.showInLessonPage = g('#texVisibleChk').checked;
          if (g('#texGroupIdInp')) d.groupId = g('#texGroupIdInp').value;
          if (g('#texGroupTitleInp')) d.groupTitle = g('#texGroupTitleInp').value;
          if (g('#texQuestionInp')) d.question = g('#texQuestionInp').value;
          if (g('#texTargetTextInp')) d.targetText = g('#texTargetTextInp').value;
          if (g('#texPinyinInp')) d.pinyin = g('#texPinyinInp').value;
          if (g('#texMeaningInp')) d.meaning = g('#texMeaningInp').value;
          if (g('#texCoachTipInp')) d.coachTip = g('#texCoachTipInp').value;
          if (g('#texImageUrlInp')) d.imageUrl = g('#texImageUrlInp').value;
          if (g('#texAudioTextInp')) d.audioText = g('#texAudioTextInp').value;
          if (g('#texAudioUrlInp')) d.audioUrl = g('#texAudioUrlInp').value;
          if (g('#texComponentsInp')) d.components = g('#texComponentsInp').value;
          if (g('#texCorrectInp')) d.correctAnswer = g('#texCorrectInp').value;
          if (g('#texRubricInp')) d.rubricHint = g('#texRubricInp').value;
          if (g('#texExplanationInp')) d.explanation = g('#texExplanationInp').value;
          container.querySelectorAll('[data-tex-opt]').forEach((inp) => {
            d[inp.getAttribute('data-tex-opt')] = inp.value;
          });
        };

        const typeSel = container.querySelector('#texTypeSel');
        if (typeSel) {
          typeSel.onchange = () => {
            syncDraftFields();
            d.type = typeSel.value;
            if (d.type === 'open-response') {
              d.isOpenAnswer = true;
              if (!d.maxPoints || d.maxPoints === 1) d.maxPoints = 10;
            } else if (d.type === 'sentence-translate' || d.type === 'question-from-answer' || d.type === 'describe-picture' || d.type === 'speak-make-sentence') {
              d.isOpenAnswer = false;
              if (!d.maxPoints || d.maxPoints === 1 || d.maxPoints === 10) d.maxPoints = 100;
              if (d.type === 'question-from-answer' || d.type === 'describe-picture' || d.type === 'speak-make-sentence') {
                d.rubricHint = '';
                d.audioText = '';
              }
            }
            render();
          };
        }
        const openChk = container.querySelector('#texOpenChk');
        if (openChk) {
          openChk.onchange = () => {
            syncDraftFields();
            d.isOpenAnswer = openChk.checked;
            if (d.isOpenAnswer && (!d.maxPoints || d.maxPoints === 1)) d.maxPoints = 10;
            render();
          };
        }
        const ttsBtn = container.querySelector('#texPreviewTtsBtn');
        if (ttsBtn) {
          ttsBtn.onclick = () => {
            syncDraftFields();
            speakPreview(d.audioText || d.targetText || d.question);
          };
        }
        container.querySelectorAll('[data-tex-upload]').forEach((inp) => {
          inp.onchange = async () => {
            const file = inp.files && inp.files[0];
            if (!file) return;
            syncDraftFields();
            const field = inp.getAttribute('data-tex-upload');
            const kind = inp.getAttribute('data-tex-kind') || 'image';
            exState.uploadingField = field;
            render();
            try {
              const url = await uploadTeacherMediaFile(ctx, file, kind);
              if (url) {
                d[field] = url;
                toast(ctx, 'Media uploaded.', 'success');
              } else {
                throw new Error('Upload succeeded without a URL.');
              }
            } catch (err) {
              toast(ctx, err.message || 'Media upload failed.', 'error');
            } finally {
              exState.uploadingField = '';
              render();
            }
          };
        });
        const cancelEdit = () => {
          exState.draft = null;
          render();
        };
        const c1 = container.querySelector('#texCancelEdit');
        const c2 = container.querySelector('#texCancelEditBottom');
        if (c1) c1.onclick = cancelEdit;
        if (c2) c2.onclick = cancelEdit;

        const saveBtn = container.querySelector('#texSaveBtn');
        if (saveBtn) {
          saveBtn.onclick = async () => {
            syncDraftFields();
            if (d.type === 'describe-picture') {
              if (!String(d.imageUrl || '').trim()) {
                toast(ctx, 'Please upload or paste a picture for "Describe the pictures."', 'error');
                return;
              }
              if (!String(d.correctAnswer || '').trim()) {
                toast(ctx, 'Please enter a Model Answer Sentence for "Describe the pictures."', 'error');
                return;
              }
            } else if (d.type === 'speak-make-sentence') {
              if (!String(d.question || '').trim()) {
                toast(ctx, 'Please enter at least one target word for "Make sentences with the following words."', 'error');
                return;
              }
            } else if (!String(d.question || '').trim() && !String(d.targetText || '').trim() && !String(d.audioText || '').trim()) {
              toast(ctx, 'Please enter a prompt, source sentence, listening script, or target text.', 'error');
              return;
            }
            if (d.type === 'question-from-answer' && !String(d.question || '').trim()) {
              toast(ctx, 'Please enter the Given Answer for "Write the questions for the given answers."', 'error');
              return;
            }
            if (d.type === 'sentence-translate' && !String(d.correctAnswer || '').trim()) {
              toast(ctx, 'Please enter a Reference English Answer for Translate the Sentence.', 'error');
              return;
            }
            if (d.type === 'question-from-answer' || d.type === 'describe-picture' || d.type === 'speak-make-sentence') {
              d.rubricHint = '';
              d.audioText = '';
            }
            exState.saving = true;
            render();
            try {
              if (d.id) {
                await requestJson(ctx, `/api/teacher/extra-exercises/${encodeURIComponent(d.id)}`, {
                  method: 'PUT',
                  body: JSON.stringify(d)
                });
                toast(ctx, 'Extra exercise updated.', 'success');
              } else {
                await requestJson(ctx, '/api/teacher/extra-exercises', {
                  method: 'POST',
                  body: JSON.stringify({ ...d, batchId: exState.batchId, lessonId: exState.lessonId, skill: exState.skill })
                });
                toast(ctx, 'Extra exercise added for this batch.', 'success');
              }
              exState.draft = null;
              await loadExtraExercises();
            } catch (err) {
              toast(ctx, err.message || 'Failed to save extra exercise.', 'error');
              exState.saving = false;
              render();
            } finally {
              exState.saving = false;
            }
          };
        }
      }

      container.querySelectorAll('[data-tex-edit]').forEach((btn) => {
        btn.onclick = () => {
          const id = btn.getAttribute('data-tex-edit');
          const found = exState.items.find((x) => x.id === id);
          if (found) {
            exState.draft = JSON.parse(JSON.stringify(found));
            render();
          }
        };
      });
      container.querySelectorAll('[data-tex-toggle]').forEach((btn) => {
        btn.onclick = async () => {
          const id = btn.getAttribute('data-tex-toggle');
          const found = exState.items.find((x) => x.id === id);
          if (!found) return;
          const next = !found.showInLessonPage;
          found.showInLessonPage = next;
          render();
          try {
            await requestJson(ctx, `/api/teacher/extra-exercises/${encodeURIComponent(id)}`, {
              method: 'PUT',
              body: JSON.stringify({ showInLessonPage: next })
            });
            toast(ctx, next ? 'Exercise is now visible to batch students.' : 'Exercise hidden from students.', 'success');
          } catch (err) {
            found.showInLessonPage = !next;
            toast(ctx, err.message || 'Could not update visibility.', 'error');
            render();
          }
        };
      });
      container.querySelectorAll('[data-tex-ask-del]').forEach((btn) => {
        btn.onclick = () => {
          exState.confirmDeleteId = btn.getAttribute('data-tex-ask-del') || '';
          render();
        };
      });
      container.querySelectorAll('[data-tex-cancel-del]').forEach((btn) => {
        btn.onclick = () => {
          exState.confirmDeleteId = '';
          render();
        };
      });
      container.querySelectorAll('[data-tex-confirm-del]').forEach((btn) => {
        btn.onclick = async () => {
          const id = btn.getAttribute('data-tex-confirm-del');
          try {
            await requestJson(ctx, `/api/teacher/extra-exercises/${encodeURIComponent(id)}`, { method: 'DELETE' });
            exState.confirmDeleteId = '';
            exState.items = exState.items.filter((x) => x.id !== id);
            toast(ctx, 'Extra exercise deleted.', 'success');
            render();
          } catch (err) {
            toast(ctx, err.message || 'Could not delete extra exercise.', 'error');
          }
        };
      });
    }

    render();
    void loadExtraExercises();
  }

  // --- 2. Student Answers & Manual Grading Tab ---
  function mountStudentAnswers(container, ctx) {
    if (!container) return;
    const batches = getAssignedBatches(ctx);
    const allLessons = typeof ctx.getLessons === 'function' ? ctx.getLessons() || [] : [];

    async function loadSubmissions() {
      ansState.loading = true;
      ansState.error = '';
      render();
      try {
        const qs = new URLSearchParams();
        if (ansState.batchFilter !== 'all') qs.set('batchId', ansState.batchFilter);
        if (ansState.lessonFilter !== 'all') qs.set('lessonId', ansState.lessonFilter);
        if (ansState.skillFilter !== 'all') qs.set('skill', ansState.skillFilter);
        if (ansState.sourceFilter !== 'all') qs.set('source', ansState.sourceFilter);
        if (ansState.statusFilter !== 'all') qs.set('status', ansState.statusFilter);
        if (ansState.search.trim()) qs.set('search', ansState.search.trim());
        const data = await requestJson(ctx, `/api/teacher/student-answers?${qs.toString()}`);
        ansState.submissions = Array.isArray(data.submissions) ? data.submissions : [];
        if (data.stats) ansState.stats = data.stats;
        ansState.loadedOnce = true;
        if (ansState.selectedId && !ansState.submissions.some((s) => s.id === ansState.selectedId)) {
          ansState.selectedId = '';
        }
        if (!ansState.selectedId && ansState.submissions.length > 0) {
          const firstPending = ansState.submissions.find((s) => s.status === 'pending_review');
          selectSubmission(firstPending || ansState.submissions[0], false);
        }
      } catch (err) {
        ansState.error = err.message || 'Could not load student answers.';
      } finally {
        ansState.loading = false;
        render();
      }
    }

    function selectSubmission(sub, shouldRender) {
      if (!sub) {
        ansState.selectedId = '';
        ansState.scoreDraft = '';
        ansState.scorePctDraft = '';
        ansState.verdictDraft = '';
        ansState.feedbackDraft = '';
      } else {
        ansState.selectedId = sub.id;
        const maxPts = Number(sub.maxPoints) > 0 ? Number(sub.maxPoints) : 1;
        const hasTeacher = sub.teacherScore !== null && sub.teacherScore !== undefined;
        ansState.scoreDraft = hasTeacher
          ? String(sub.teacherScore)
          : sub.isOpenAnswer
          ? ''
          : String(sub.autoScore ?? 0);
        const derivedPct =
          sub.scorePct !== null && sub.scorePct !== undefined && Number.isFinite(Number(sub.scorePct))
            ? Math.round(Number(sub.scorePct))
            : hasTeacher
            ? Math.round((Number(sub.teacherScore) / maxPts) * 100)
            : sub.isOpenAnswer
            ? ''
            : Math.round((Number(sub.autoScore || 0) / maxPts) * 100);
        ansState.scorePctDraft = derivedPct === '' ? '' : String(Math.max(0, Math.min(100, derivedPct)));
        ansState.verdictDraft =
          sub.verdict === 'correct' || sub.verdict === 'partially_correct' || sub.verdict === 'incorrect'
            ? sub.verdict
            : derivedPct === ''
            ? 'correct'
            : Number(derivedPct) >= 85
            ? 'correct'
            : Number(derivedPct) >= 40
            ? 'partially_correct'
            : 'incorrect';
        ansState.feedbackDraft = sub.teacherFeedback || '';
      }
      if (shouldRender) render();
    }

    async function runAiGradeOverride() {
      const sub = ansState.submissions.find((s) => s.id === ansState.selectedId);
      if (!sub) return;
      ansState.aiGrading = true;
      render();
      try {
        const data = await requestJson(ctx, `/api/teacher/student-answers/${encodeURIComponent(sub.id)}/ai-grade`, {
          method: 'POST',
          timeoutMs: 45000,
          body: JSON.stringify({
            referenceAnswer: sub.referenceAnswer || '',
            acceptedAnswers: sub.acceptedAnswers || ''
          })
        });
        if (data.submission) {
          const idx = ansState.submissions.findIndex((s) => s.id === sub.id);
          if (idx >= 0) ansState.submissions[idx] = data.submission;
          selectSubmission(data.submission, false);
        }
        toast(ctx, 'AI grade updated and applied.', 'success');
        await loadSubmissions();
      } catch (err) {
        toast(ctx, err.message || 'AI grading failed.', 'error');
      } finally {
        ansState.aiGrading = false;
        render();
      }
    }

    async function saveGrade(advanceNext) {
      const sub = ansState.submissions.find((s) => s.id === ansState.selectedId);
      if (!sub) return;
      const exTypeKey = String(sub.exerciseType || '').toLowerCase();
      const isAiWritingSub =
        exTypeKey === 'sentence-translate' ||
        exTypeKey === 'question-from-answer' ||
        exTypeKey === 'describe-picture' ||
        exTypeKey === 'speak-make-sentence';
      const maxPts = Number(sub.maxPoints) > 0 ? Number(sub.maxPoints) : 1;
      let numScore = Number(ansState.scoreDraft);
      let scorePct = ansState.scorePctDraft !== '' ? Number(ansState.scorePctDraft) : null;
      if (isAiWritingSub && scorePct !== null && Number.isFinite(scorePct)) {
        if (scorePct < 0 || scorePct > 100) {
          toast(ctx, 'Please enter a percentage score between 0 and 100.', 'error');
          return;
        }
        numScore = Math.round((scorePct / 100) * maxPts * 10) / 10;
      } else {
        if (ansState.scoreDraft === '' || !Number.isFinite(numScore) || numScore < 0 || numScore > maxPts) {
          toast(ctx, `Please enter a valid score between 0 and ${maxPts}.`, 'error');
          return;
        }
        scorePct = Math.max(0, Math.min(100, Math.round((numScore / maxPts) * 100)));
      }
      ansState.saving = true;
      render();
      try {
        const data = await requestJson(ctx, `/api/teacher/student-answers/${encodeURIComponent(sub.id)}/grade`, {
          method: 'PUT',
          body: JSON.stringify({
            teacherScore: numScore,
            scorePct,
            verdict: isAiWritingSub ? ansState.verdictDraft : undefined,
            teacherFeedback: ansState.feedbackDraft
          })
        });
        if (data.submission) {
          const idx = ansState.submissions.findIndex((s) => s.id === sub.id);
          if (idx >= 0) ansState.submissions[idx] = data.submission;
        }
        toast(ctx, isAiWritingSub ? 'Teacher grade override saved.' : 'Grade and written feedback saved.', 'success');
        if (advanceNext) {
          const nextPending = ansState.submissions.find((s) => s.status === 'pending_review' && s.id !== sub.id);
          if (nextPending) selectSubmission(nextPending, false);
        }
        await loadSubmissions();
      } catch (err) {
        toast(ctx, err.message || 'Could not save grade.', 'error');
      } finally {
        ansState.saving = false;
        render();
      }
    }

    function render() {
      const selected = ansState.submissions.find((s) => s.id === ansState.selectedId) || null;
      const stats = ansState.stats || { total: 0, pendingReview: 0, graded: 0, autoGraded: 0, averageScorePct: 0 };

      container.innerHTML = `
        <div class="tex-root">
          <div class="teacher-hero-row">
            <div>
              <h1 class="teacher-hero-title">Student Answers</h1>
              <p class="teacher-hero-sub">Review answers from students in your assigned batches across both standard curriculum exercises and batch extra exercises, and grade open answers with a manual score and written feedback.</p>
            </div>
            <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" id="ansRefreshBtn" ${ansState.loading ? 'disabled' : ''}>Refresh</button>
          </div>

          ${ansState.error ? `<div class="tex-alert is-error" role="alert">${esc(ansState.error)}</div>` : ''}

          <div class="teacher-kpi-grid tex-kpi-row">
            <div class="teacher-kpi-card">
              <div class="teacher-kpi-label">Total Submissions</div>
              <div class="teacher-kpi-val tex-tabular">${stats.total}</div>
            </div>
            <div class="teacher-kpi-card">
              <div class="teacher-kpi-label">Pending Open Grading</div>
              <div class="teacher-kpi-val tex-tabular ${stats.pendingReview > 0 ? 'tex-is-amber' : ''}">${stats.pendingReview}</div>
            </div>
            <div class="teacher-kpi-card">
              <div class="teacher-kpi-label">Graded by Teacher</div>
              <div class="teacher-kpi-val tex-tabular">${stats.graded}</div>
            </div>
            <div class="teacher-kpi-card">
              <div class="teacher-kpi-label">Average Score</div>
              <div class="teacher-kpi-val tex-tabular">${stats.averageScorePct}%</div>
            </div>
          </div>

          <div class="tex-filter-bar">
            <input type="search" class="teacher-input tex-search" id="ansSearchInp" placeholder="Search student, lesson, or answer…" value="${esc(ansState.search)}">
            <select class="teacher-select" id="ansBatchSel" aria-label="Filter by batch">
              <option value="all">All Batches</option>
              ${batches.map((b) => `<option value="${esc(b.batchId)}" ${ansState.batchFilter === String(b.batchId) ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}
            </select>
            <select class="teacher-select" id="ansLessonSel" aria-label="Filter by lesson">
              <option value="all">All Lessons</option>
              ${allLessons.map((l) => `<option value="${esc(l.id)}" ${ansState.lessonFilter === String(l.id) ? 'selected' : ''}>${esc(l.title || l.id)}</option>`).join('')}
            </select>
            <select class="teacher-select" id="ansSkillSel" aria-label="Filter by skill">
              <option value="all" ${ansState.skillFilter === 'all' ? 'selected' : ''}>All Skills</option>
              <option value="listening" ${ansState.skillFilter === 'listening' ? 'selected' : ''}>Listening</option>
              <option value="reading" ${ansState.skillFilter === 'reading' ? 'selected' : ''}>Reading</option>
              <option value="writing" ${ansState.skillFilter === 'writing' ? 'selected' : ''}>Writing</option>
              <option value="speaking" ${ansState.skillFilter === 'speaking' ? 'selected' : ''}>Speaking</option>
            </select>
            <select class="teacher-select" id="ansSourceSel" aria-label="Filter by source">
              <option value="all" ${ansState.sourceFilter === 'all' ? 'selected' : ''}>Standard + Extra</option>
              <option value="standard" ${ansState.sourceFilter === 'standard' ? 'selected' : ''}>Standard Lesson</option>
              <option value="extra" ${ansState.sourceFilter === 'extra' ? 'selected' : ''}>Batch Extra</option>
            </select>
            <select class="teacher-select" id="ansStatusSel" aria-label="Filter by status">
              <option value="all" ${ansState.statusFilter === 'all' ? 'selected' : ''}>All Statuses</option>
              <option value="pending_review" ${ansState.statusFilter === 'pending_review' ? 'selected' : ''}>Pending Grade</option>
              <option value="graded" ${ansState.statusFilter === 'graded' ? 'selected' : ''}>Graded</option>
              <option value="auto_graded" ${ansState.statusFilter === 'auto_graded' ? 'selected' : ''}>Auto-Checked</option>
            </select>
          </div>

          ${
            ansState.loading && !ansState.loadedOnce
              ? `<div class="tex-empty-box">Loading student answers…</div>`
              : ansState.submissions.length === 0
              ? `<div class="tex-empty-box">
                   <strong>No student answers match your filters</strong>
                   <p>When signed-in students submit Listening, Reading, Writing, or Speaking exercises (standard or batch extra), their answers appear here for review and grading.</p>
                 </div>`
              : `
                <div class="tex-split-layout">
                  <div class="tex-list-pane" role="list">
                    ${ansState.submissions
                      .map((s) => {
                        const isSel = s.id === ansState.selectedId;
                        const subType = String(s.exerciseType || '').toLowerCase();
                        const isQfa = subType === 'question-from-answer';
                        const isTrans = subType === 'sentence-translate';
                        const isDescPic = subType === 'describe-picture';
                        const isSpeakSent = subType === 'speak-make-sentence';
                        const isAiWriting = isTrans || isQfa || isDescPic || isSpeakSent;
                        const shortTypeLabel = isQfa
                          ? 'Write Question'
                          : isTrans
                          ? 'Translate Sentence'
                          : isDescPic
                          ? 'Describe Picture'
                          : isSpeakSent
                          ? 'Make Sentences'
                          : skillLabel(s.skill);
                        const scoreTxt = isAiWriting && s.scorePct !== null && s.scorePct !== undefined
                          ? `${s.scorePct}%`
                          : s.teacherScore !== null && s.teacherScore !== undefined
                          ? `${s.teacherScore}/${s.maxPoints}`
                          : s.isOpenAnswer
                          ? `—/${s.maxPoints}`
                          : `${s.autoScore}/${s.maxPoints}`;
                        const subStatusTxt = isAiWriting && s.gradingSource
                          ? gradingSourceLabel(s.gradingSource) || statusLabel(s.status)
                          : statusLabel(s.status);
                        return `
                          <button type="button" class="tex-sub-row ${isSel ? 'is-selected' : ''}" data-ans-pick="${esc(s.id)}">
                            <div class="tex-sub-row-top">
                              <strong>${esc(s.studentName)}</strong>
                              <span class="tex-tabular tex-sub-score">${esc(scoreTxt)}</span>
                            </div>
                            <div class="tex-sub-row-meta">
                              <span>${esc(s.lessonTitle || s.lessonId)}</span>
                              <span>·</span>
                              <span>${esc(shortTypeLabel)}</span>
                              <span>·</span>
                              <span>${s.exerciseSource === 'extra' ? 'Batch Extra' : 'Standard'}</span>
                            </div>
                            <div class="tex-sub-row-foot">
                              <span class="tex-status-text is-${esc(s.status)}">${esc(subStatusTxt)}${isAiWriting && s.verdict ? ` · ${esc(verdictLabel(s.verdict))}` : ''}</span>
                              <span>·</span>
                              <span class="tex-tabular">${esc(fmtDate(s.updatedAt))}</span>
                            </div>
                          </button>
                        `;
                      })
                      .join('')}
                  </div>

                  <div class="tex-detail-pane">
                    ${
                      !selected
                        ? `<div class="tex-empty-box">Select a student answer on the left to review and grade.</div>`
                        : (() => {
                            const selType = String(selected.exerciseType || '').toLowerCase();
                            const isQfa = selType === 'question-from-answer';
                            const isTrans = selType === 'sentence-translate';
                            const isDescPic = selType === 'describe-picture';
                            const isSpeakSent = selType === 'speak-make-sentence';
                            const isAiWriting = isTrans || isQfa || isDescPic || isSpeakSent;
                            const detailTypeLabel = isQfa
                              ? 'Writing · Write the questions for the given answers.'
                              : isTrans
                              ? 'Writing · Translate the Sentence'
                              : isDescPic
                              ? 'Writing · Describe the pictures.'
                              : isSpeakSent
                              ? 'Speaking · Make sentences with the following words'
                              : skillLabel(selected.skill);
                            const verdictTxt = verdictLabel(selected.verdict);
                            const sourceTxt = gradingSourceLabel(selected.gradingSource) || statusLabel(selected.status);
                            const pctVal =
                              selected.scorePct !== null && selected.scorePct !== undefined
                                ? `${selected.scorePct}%`
                                : selected.teacherScore !== null && selected.teacherScore !== undefined && Number(selected.maxPoints) > 0
                                ? `${Math.round((Number(selected.teacherScore) / Number(selected.maxPoints)) * 100)}%`
                                : '—';
                            const usedWordsArr = Array.isArray(selected.usedWords) ? selected.usedWords.filter(Boolean) : [];
                            const missingWordsArr = Array.isArray(selected.missingWords) ? selected.missingWords.filter(Boolean) : [];
                            return `
                              <div class="tex-detail-head">
                                <div>
                                  <h3>${esc(selected.studentName)}</h3>
                                  <div class="tex-item-meta">
                                    <span>${esc(selected.lessonTitle || selected.lessonId)}</span>
                                    <span>·</span>
                                    <span>${esc(detailTypeLabel)}</span>
                                    <span>·</span>
                                    <span>${selected.exerciseSource === 'extra' ? 'Batch Extra' : 'Standard Lesson'}</span>
                                    <span>·</span>
                                    <span class="tex-status-text is-${esc(selected.status)}">${esc(sourceTxt)}</span>
                                  </div>
                                </div>
                                <span class="tex-tabular tex-detail-time">${esc(fmtDate(selected.updatedAt))}</span>
                              </div>

                              <div class="tex-detail-block">
                                <div class="tex-block-label">${
                                  isSpeakSent
                                    ? 'Target Word(s)'
                                    : isDescPic
                                    ? 'Picture &amp; Optional Prompt'
                                    : isQfa
                                    ? 'Given Answer (Prompt)'
                                    : isTrans
                                    ? 'Source Sentence'
                                    : 'Question Prompt'
                                }</div>
                                ${
                                  isDescPic && selected.imageUrl
                                    ? `<div class="tex-pic-thumb-wrap"><img src="${esc(resolveMediaUrl(selected.imageUrl))}" alt="Submitted exercise picture" class="tex-pic-thumb" /></div>`
                                    : ''
                                }
                                ${
                                  isDescPic && !String(selected.questionSnapshot || '').trim()
                                    ? `<div class="tex-muted-line">No extra keywords/prompt provided.</div>`
                                    : `<div class="tex-block-body">${esc(selected.questionSnapshot || '(Exercise prompt)')}</div>`
                                }
                              </div>

                              ${
                                isAiWriting && selected.referenceAnswer
                                  ? `
                                    <div class="tex-detail-block">
                                      <div class="tex-block-label">${
                                        isSpeakSent
                                          ? 'Sample Sentence'
                                          : isDescPic
                                          ? 'Model Answer Sentence'
                                          : isQfa
                                          ? 'Reference Expected Question'
                                          : 'Reference English Answer'
                                      }</div>
                                      <div class="tex-block-body" style="color:#0f766e; font-weight:600;">${esc(selected.referenceAnswer)}</div>
                                      ${selected.acceptedAnswers ? `<div class="tex-muted-line">Also accepted: ${esc(selected.acceptedAnswers)}</div>` : ''}
                                    </div>
                                  `
                                  : ''
                              }

                              ${
                                isSpeakSent && selected.studentAudioUrl
                                  ? `
                                    <div class="tex-detail-block">
                                      <div class="tex-block-label">Student Audio Recording</div>
                                      <audio controls preload="metadata" src="${esc(resolveMediaUrl(selected.studentAudioUrl))}" style="width:100%; height:38px; margin-top:4px;"></audio>
                                    </div>
                                  `
                                  : ''
                              }

                              <div class="tex-detail-block">
                                <div class="tex-block-label">${
                                  isSpeakSent
                                    ? 'AI Transcript of Student Recording'
                                    : isDescPic
                                    ? "Student's Sentence"
                                    : isQfa
                                    ? "Student's Written Question"
                                    : isTrans
                                    ? 'Student English Translation'
                                    : 'Student Answer'
                                }</div>
                                <div class="tex-answer-box">${esc(selected.studentAnswer || selected.selectedOption || '(No answer text submitted)').replace(/\n/g, '<br>')}</div>
                                ${
                                  isSpeakSent && (usedWordsArr.length || missingWordsArr.length)
                                    ? `<div style="display:flex; flex-wrap:wrap; gap:8px; margin-top:8px; font-size:0.8rem;">
                                         ${usedWordsArr.length ? `<span style="color:#166534; font-weight:600;">Used: ${esc(usedWordsArr.join(', '))}</span>` : ''}
                                         ${missingWordsArr.length ? `<span style="color:#991b1b; font-weight:600;">Missing: ${esc(missingWordsArr.join(', '))}</span>` : ''}
                                       </div>`
                                    : ''
                                }
                                ${
                                  isAiWriting
                                    ? `
                                      <div style="display:flex; flex-wrap:wrap; align-items:center; gap:8px; margin-top:10px;">
                                        <span style="padding:3px 10px; border-radius:999px; font-size:0.78rem; font-weight:700; background:${selected.verdict === 'correct' ? '#dcfce7; color:#166534' : selected.verdict === 'partially_correct' ? '#fef3c7; color:#92400e' : selected.verdict === 'incorrect' ? '#fee2e2; color:#991b1b' : '#f1f5f9; color:#334155'};">
                                          ${esc(verdictTxt || 'Pending')} (${esc(pctVal)})
                                        </span>
                                        <span style="padding:3px 10px; border-radius:999px; font-size:0.75rem; font-weight:600; background:#eff6ff; color:#1d4ed8;">
                                          Source: ${esc(sourceTxt)}
                                        </span>
                                      </div>
                                      ${
                                        selected.aiFeedback
                                          ? `<div style="margin-top:10px; padding:10px 12px; border-radius:10px; background:#f8fafc; border:1px solid #e2e8f0; font-size:0.86rem; color:#334155;">
                                               <div style="font-size:0.75rem; font-weight:700; color:#475569; margin-bottom:4px;">AI Evaluation${selected.aiScorePct !== null && selected.aiScorePct !== undefined ? ` (${selected.aiScorePct}%)` : ''}</div>
                                               <div>${esc(selected.aiFeedback)}</div>
                                               ${selected.aiSuggestion ? `<div style="margin-top:4px; color:#0f766e;"><strong>Suggested:</strong> ${esc(selected.aiSuggestion)}</div>` : ''}
                                             </div>`
                                          : ''
                                      }
                                    `
                                    : selected.pronunciationScore !== null && selected.pronunciationScore !== undefined
                                    ? `<div class="tex-muted-line tex-tabular">Pronunciation Check Score: ${selected.pronunciationScore}%</div>`
                                    : selected.isCorrect !== null && !selected.isOpenAnswer
                                    ? `<div class="tex-muted-line">Auto-Check Result: ${selected.isCorrect ? 'Correct' : 'Incorrect'}</div>`
                                    : ''
                                }
                              </div>

                              <div class="tex-grade-form">
                                ${
                                  isAiWriting
                                    ? `
                                      <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; margin-bottom:6px;">
                                        <strong style="font-size:0.88rem; color:#0f172a;">AI &amp; Teacher Grade Override</strong>
                                        <button type="button" class="teacher-btn teacher-btn-secondary teacher-btn-sm" id="ansAiGradeBtn" ${ansState.aiGrading || ansState.saving ? 'disabled' : ''}>
                                          ${ansState.aiGrading ? 'AI Grading…' : '✨ AI Grade / Override'}
                                        </button>
                                      </div>
                                      <div style="display:grid; grid-template-columns:1fr 140px; gap:10px;">
                                        <label class="tex-field">
                                          <span>Teacher Verdict Override</span>
                                          <select class="teacher-select" id="ansVerdictSel">
                                            <option value="correct" ${ansState.verdictDraft === 'correct' ? 'selected' : ''}>Correct</option>
                                            <option value="partially_correct" ${ansState.verdictDraft === 'partially_correct' ? 'selected' : ''}>Partially Correct</option>
                                            <option value="incorrect" ${ansState.verdictDraft === 'incorrect' ? 'selected' : ''}>Incorrect</option>
                                          </select>
                                        </label>
                                        <label class="tex-field">
                                          <span>Score (%)</span>
                                          <input type="number" step="1" min="0" max="100" class="teacher-input tex-tabular" id="ansScorePctInp" value="${esc(ansState.scorePctDraft)}" placeholder="0 – 100">
                                        </label>
                                      </div>
                                    `
                                    : `
                                      <label class="tex-field" style="max-width:190px;">
                                        <span>Manual Score (max ${esc(selected.maxPoints)})</span>
                                        <input type="number" step="0.5" min="0" max="${esc(selected.maxPoints)}" class="teacher-input tex-tabular" id="ansScoreInp" value="${esc(ansState.scoreDraft)}" placeholder="0 – ${esc(selected.maxPoints)}">
                                      </label>
                                    `
                                }
                                <label class="tex-field">
                                  <span>Written Feedback Comment</span>
                                  <textarea rows="4" class="teacher-input" id="ansFeedbackInp" placeholder="Write helpful feedback for the student…">${esc(ansState.feedbackDraft)}</textarea>
                                </label>
                                ${
                                  selected.gradedAt
                                    ? `<div class="tex-muted-line">Last teacher override by ${esc(selected.gradedByName || 'Teacher')} · ${esc(fmtDate(selected.gradedAt))}</div>`
                                    : ''
                                }
                                <div class="tex-grade-actions">
                                  <button type="button" class="teacher-btn teacher-btn-primary" id="ansSaveGradeBtn" ${ansState.saving || ansState.aiGrading ? 'disabled' : ''}>
                                    ${ansState.saving ? 'Saving…' : isAiWriting ? 'Save Teacher Override' : 'Save Grade'}
                                  </button>
                                  <button type="button" class="teacher-btn teacher-btn-secondary" id="ansSaveNextBtn" ${ansState.saving || ansState.aiGrading ? 'disabled' : ''}>
                                    Save &amp; Next Pending
                                  </button>
                                </div>
                              </div>
                            `;
                          })()
                    }
                  </div>
                </div>
              `
          }
        </div>
      `;

      const refBtn = container.querySelector('#ansRefreshBtn');
      if (refBtn) refBtn.onclick = () => void loadSubmissions();

      const bindFilter = (sel, key) => {
        const el = container.querySelector(sel);
        if (el) {
          el.onchange = () => {
            ansState[key] = el.value;
            void loadSubmissions();
          };
        }
      };
      bindFilter('#ansBatchSel', 'batchFilter');
      bindFilter('#ansLessonSel', 'lessonFilter');
      bindFilter('#ansSkillSel', 'skillFilter');
      bindFilter('#ansSourceSel', 'sourceFilter');
      bindFilter('#ansStatusSel', 'statusFilter');

      const searchEl = container.querySelector('#ansSearchInp');
      if (searchEl) {
        let timer = null;
        searchEl.oninput = () => {
          ansState.search = searchEl.value;
          clearTimeout(timer);
          timer = setTimeout(() => void loadSubmissions(), 260);
        };
      }

      container.querySelectorAll('[data-ans-pick]').forEach((btn) => {
        btn.onclick = () => {
          const id = btn.getAttribute('data-ans-pick');
          const found = ansState.submissions.find((s) => s.id === id);
          if (found) selectSubmission(found, true);
        };
      });

      const scoreInp = container.querySelector('#ansScoreInp');
      if (scoreInp) scoreInp.oninput = () => { ansState.scoreDraft = scoreInp.value; };
      const scorePctInp = container.querySelector('#ansScorePctInp');
      if (scorePctInp) {
        scorePctInp.oninput = () => {
          ansState.scorePctDraft = scorePctInp.value;
          const pctNum = Number(scorePctInp.value);
          if (Number.isFinite(pctNum)) {
            const sub = ansState.submissions.find((s) => s.id === ansState.selectedId);
            const maxPts = sub && Number(sub.maxPoints) > 0 ? Number(sub.maxPoints) : 100;
            ansState.scoreDraft = String(Math.round((Math.max(0, Math.min(100, pctNum)) / 100) * maxPts * 10) / 10);
          }
        };
      }
      const verdictSel = container.querySelector('#ansVerdictSel');
      if (verdictSel) {
        verdictSel.onchange = () => {
          ansState.verdictDraft = verdictSel.value;
          const suggestedPct = verdictSel.value === 'correct' ? 100 : verdictSel.value === 'partially_correct' ? 60 : 0;
          ansState.scorePctDraft = String(suggestedPct);
          if (scorePctInp) scorePctInp.value = String(suggestedPct);
          const sub = ansState.submissions.find((s) => s.id === ansState.selectedId);
          const maxPts = sub && Number(sub.maxPoints) > 0 ? Number(sub.maxPoints) : 100;
          ansState.scoreDraft = String(Math.round((suggestedPct / 100) * maxPts * 10) / 10);
        };
      }
      const fbInp = container.querySelector('#ansFeedbackInp');
      if (fbInp) fbInp.oninput = () => { ansState.feedbackDraft = fbInp.value; };

      const aiBtn = container.querySelector('#ansAiGradeBtn');
      if (aiBtn) aiBtn.onclick = () => void runAiGradeOverride();
      const saveBtn = container.querySelector('#ansSaveGradeBtn');
      if (saveBtn) saveBtn.onclick = () => void saveGrade(false);
      const nextBtn = container.querySelector('#ansSaveNextBtn');
      if (nextBtn) nextBtn.onclick = () => void saveGrade(true);
    }

    render();
    void loadSubmissions();
  }

  window.JiedeTeacherExercises = {
    mountExtraExercises,
    mountStudentAnswers
  };
})();
