
/* =========================================================
   JIEDEEDU
   Main JavaScript
========================================================= */


/* =========================================================
   GLOBAL DATA
========================================================= */

let workbook = null;

let lessonData = [];
let vocabularyData = [];
let storyData = [];
let exercisesData = [];
let writingData = [];


/* =========================================================
   HELPERS
========================================================= */

function escapeHTML(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function escapeXmlText(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

window.__lpHandleLessonCardImgError = function (img) {
  if (!img) return;
  try {
    const src = String(img.src || "");
    if (src.endsWith(".jpg")) {
      img.src = src.replace(/\.jpg$/, ".svg");
      return;
    }
    if (src.endsWith(".svg")) {
      img.src = src.replace(/\.svg$/, ".png");
      return;
    }
    img.onerror = null;
    const rawTitle = img.getAttribute("data-fallback-title") || "Chinese Lesson";
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450" width="100%" height="100%"><rect width="800" height="450" fill="#fff7ed"/><text x="50%" y="45%" font-size="56" text-anchor="middle">📖</text><text x="50%" y="65%" font-size="28" font-weight="bold" fill="#ea580c" text-anchor="middle">${escapeXmlText(rawTitle)}</text></svg>`;
    img.src = "data:image/svg+xml;utf8," + encodeURIComponent(svg);
  } catch (_) {}
};

function backendApiUrl(path) {
  if (window.LinguaBackend && typeof window.LinguaBackend.apiUrl === "function") {
    return window.LinguaBackend.apiUrl(path);
  }
  return path;
}

function backendAssetUrl(path) {
  if (window.LinguaBackend && typeof window.LinguaBackend.assetUrl === "function") {
    return window.LinguaBackend.assetUrl(path);
  }
  return path;
}

function backendAvailable() {
  if (window.LinguaBackend && typeof window.LinguaBackend.hasBackend === "function") {
    return window.LinguaBackend.hasBackend();
  }
  return true;
}


/* =========================================================
   DOM READY
========================================================= */

function isAuthenticatedMember() {
  return Boolean(window.LinguaAuth && typeof window.LinguaAuth.getState === "function" && window.LinguaAuth.getState().user);
}

function getScopedProgressKey() {
  const uid = window.LinguaAuth?.getState()?.user?.uid;
  return uid ? `linguapath_lesson_progress_${uid}` : "linguapath_lesson_progress";
}

function clearLegacyFavoritesStorage() {
  try {
    localStorage.removeItem("linguapath_favorites");
    localStorage.removeItem("linguapath_favorite_reels");
  } catch (e) {}
}

document.addEventListener("DOMContentLoaded", () => {
  clearLegacyFavoritesStorage();
  setupThemeToggle();
  setupMobileMenu();
  setupSearchAndFilter();
  setupCompletionModalListeners();
  updateHeaderStreakUI();
  setupStreakBadgeInteractions();
  updateUserLevelUI();
  setupUserLevelInteractions();
  setupReminderUI();
  startDailyReminderScheduler();
  setupReviewMode();
  setupReelsInteractions();
  initHomepageHydration();
  loadWorkbook();

  window.addEventListener("lingua-auth-change", () => {
    updateHeaderStreakUI();
    updateUserLevelUI();
    updateReminderBellUI();
    updateReminderGoalStatusUI();
    checkAndTriggerDailyReminder();
    if (typeof renderLearningHub === "function") {
      renderLearningHub();
    }
    if (typeof syncSrsOnAuthChange === "function") {
      syncSrsOnAuthChange();
    }
    if (typeof refreshOpenCompletionModal === "function") {
      refreshOpenCompletionModal();
    }
  });

  window.addEventListener("storage", (e) => {
    if (e.key === "linguapath_local_lesson_pricing" || e.key === "linguapath_cms_lessons_v3" || e.key === "linguapath_cms_reels_v3") {
      loadWorkbook();
      if (typeof renderLearningHub === "function") renderLearningHub();
    }
  });

  window.addEventListener("linguapath-content-change", (e) => {
    if (!e.detail || e.detail.domain === "lessons") {
      loadWorkbook();
      if (typeof renderLearningHub === "function") renderLearningHub();
    }
  });

  window.addEventListener("lingua-site-config-change", (e) => {
    if (e && e.detail) cachedHomeSiteConfig = e.detail;
    if (typeof renderLearningHub === "function") renderLearningHub();
  });

  window.addEventListener("linguapath-catalog-synced", () => {
    if (typeof renderLearningHub === "function") renderLearningHub();
  });
});


/* =========================================================
   LOAD EXCEL WORKBOOK & LESSON DATA
========================================================= */

async function loadWorkbook() {
  let loaded = false;

  // Strategy 0: Static Excel Content Store (Local Admin Draft -> Repository data/lessons.xlsx -> .json fallback)
  if (window.LinguaContentStore && typeof window.LinguaContentStore.loadLessonsWorkbook === "function") {
    try {
      const storeRes = await window.LinguaContentStore.loadLessonsWorkbook();
      if (storeRes && storeRes.sheets && Array.isArray(storeRes.sheets.Lessons) && storeRes.sheets.Lessons.length > 0) {
        lessonData = storeRes.sheets.Lessons || [];
        vocabularyData = storeRes.sheets.Vocabulary || [];
        exercisesData = storeRes.sheets.Exercises || [];
        writingData = storeRes.sheets.Writing || [];
        loaded = true;
      }
    } catch (storeErr) {
      console.warn("Content store lesson load note:", storeErr);
    }
  }

  // Strategy 1: Direct Excel parsing if SheetJS (XLSX) is present
  if (!loaded && typeof XLSX !== "undefined") {
    try {
      const response = await fetch("data/lessons.xlsx");

      if (response.ok) {
        const arrayBuffer = await response.arrayBuffer();

        workbook = XLSX.read(arrayBuffer, {
          type: "array"
        });

        if (workbook && workbook.SheetNames) {
          if (workbook.SheetNames.includes("Lessons")) {
            lessonData = XLSX.utils.sheet_to_json(
              workbook.Sheets["Lessons"],
              { defval: "" }
            );
          }

          if (workbook.SheetNames.includes("Vocabulary")) {
            vocabularyData = XLSX.utils.sheet_to_json(
              workbook.Sheets["Vocabulary"],
              { defval: "" }
            );
          }

          if (workbook.SheetNames.includes("Story")) {
            storyData = XLSX.utils.sheet_to_json(
              workbook.Sheets["Story"],
              { defval: "" }
            );
          }

          if (workbook.SheetNames.includes("Exercises")) {
            exercisesData = XLSX.utils.sheet_to_json(
              workbook.Sheets["Exercises"],
              { defval: "" }
            );
          }

          if (workbook.SheetNames.includes("Writing")) {
            writingData = XLSX.utils.sheet_to_json(
              workbook.Sheets["Writing"],
              { defval: "" }
            );
          }

          if (lessonData.length > 0) {
            loaded = true;
          }
        }
      }
    } catch (excelError) {
      console.warn("Client-side Excel parsing note:", excelError);
    }
  }

  // Strategy 3: Static JSON file data/lessons.json
  if (!loaded) {
    try {
      const jsonResponse = await fetch("data/lessons.json");

      const ct = jsonResponse && jsonResponse.headers ? String(jsonResponse.headers.get("content-type") || "") : "";
      if (jsonResponse.ok && !/text\/html/i.test(ct)) {
        const jsonData = await jsonResponse.json();

        if (jsonData.sheets) {
          lessonData = jsonData.sheets["Lessons"] || [];
          vocabularyData = jsonData.sheets["Vocabulary"] || [];
          storyData = jsonData.sheets["Story"] || [];
          exercisesData = jsonData.sheets["Exercises"] || [];
          writingData = jsonData.sheets["Writing"] || [];

          if (lessonData.length > 0) {
            loaded = true;
          }
        }
      }
    } catch (jsonError) {
      console.warn("Static JSON fallback note:", jsonError);
    }
  }

  // Strategy 4: Embedded fallback data matching data/lessons.xlsx
  if (!loaded) {
    console.info("Using embedded lesson dataset.");
    lessonData = getFallbackLessonData();
    vocabularyData = getFallbackVocabularyData();
    storyData = getFallbackStoryData();
    loaded = true;
  }

  // Ensure vocabulary & story fallbacks are populated if sheets were empty
  if (!vocabularyData || !vocabularyData.length) {
    vocabularyData = getFallbackVocabularyData();
  }
  if (!storyData || !storyData.length) {
    storyData = getFallbackStoryData();
  }

  if (loaded) {
    /*
      Render the learning hub
    */
    renderLearningHub();
  } else {
    showWorkbookError();
  }
}

/* =========================================================
   FALLBACK DATASETS (mirrors data/lessons.xlsx)
========================================================= */



function getFallbackLessonData() {
  return [
    {
      id: "lesson-01",
      title: "Xiaoming's Day",
      chineseTitle: "小明的一天",
      pinyin: "Xiǎomíng de yì tiān",
      meaning: "Xiaoming's Day",
      level: "Beginner",
      description: "Learn Chinese through a simple story.",
      video: "assets/video/story-01.mp4",
      poster: "assets/images/story-poster.jpg",
      keywords: "morning, routine, breakfast, school, happy, day, get up, early, 早上, 起床, 学校, 早饭, 开心"
    },
    {
      id: "lesson-02",
      title: "Xiaoming Buys Fruit",
      chineseTitle: "小明买水果",
      pinyin: "Xiǎomíng mǎi shuǐguǒ",
      meaning: "Xiaoming Buys Fruit",
      level: "Beginner",
      description: "Follow Xiaoming to the lively fruit market as he buys fresh sweet apples.",
      video: "assets/video/story-02.mp4",
      poster: "assets/images/story2-poster.svg",
      keywords: "fruit, market, apple, shopping, fresh, sweet, delicious, red, buy, 水果, 市场, 苹果, 买, 甜, 好吃"
    }
  ];
}

function getFallbackVocabularyData() {
  return [
    { lessonId: "lesson-01", order: 1, character: "早上", pinyin: "zǎoshang", meaning: "morning", audio: "assets/audio/zaoshang.mp3" },
    { lessonId: "lesson-01", order: 2, character: "起床", pinyin: "qǐchuáng", meaning: "get up", audio: "assets/audio/qichuang.mp3" },
    { lessonId: "lesson-01", order: 3, character: "学校", pinyin: "xuéxiào", meaning: "school", audio: "assets/audio/xuexiao.mp3" },
    { lessonId: "lesson-01", order: 4, character: "开心", pinyin: "kāixīn", meaning: "happy", audio: "assets/audio/kaixin.mp3" },

    { lessonId: "lesson-02", order: 1, character: "水果", pinyin: "shuǐguǒ", meaning: "fruit", audio: "assets/audio/shuiguo.mp3" },
    { lessonId: "lesson-02", order: 2, character: "市场", pinyin: "shìchǎng", meaning: "market", audio: "assets/audio/shichang.mp3" },
    { lessonId: "lesson-02", order: 3, character: "苹果", pinyin: "píngguǒ", meaning: "apple", audio: "assets/audio/pingguo.mp3" },
    { lessonId: "lesson-02", order: 4, character: "新鲜", pinyin: "xīnxiān", meaning: "fresh", audio: "assets/audio/xinxian.mp3" }
  ];
}

function getFallbackStoryData() {
  return [
    { lessonId: "lesson-01", order: 1, chinese: "小明早上七点起床。", pinyin: "Xiǎomíng zǎoshang qī diǎn qǐchuáng.", english: "Xiaoming gets up at seven in the morning.", image: "assets/images/story-01.jpg", audio: "assets/audio/story-01.mp3" },
    { lessonId: "lesson-01", order: 2, chinese: "他洗脸刷牙。", pinyin: "Tā xǐliǎn shuāyá.", english: "He washes his face and brushes his teeth.", image: "assets/images/story-02.jpg", audio: "assets/audio/story-02.mp3" },
    { lessonId: "lesson-01", order: 3, chinese: "他吃早饭。", pinyin: "Tā chī zǎofàn.", english: "He eats breakfast.", image: "assets/images/story-03.jpg", audio: "assets/audio/story-03.mp3" },
    { lessonId: "lesson-01", order: 4, chinese: "然后，他去学校。", pinyin: "Ránhòu, tā qù xuéxiào.", english: "Then, he goes to school.", image: "assets/images/story-04.jpg", audio: "assets/audio/story-04.mp3" },
    { lessonId: "lesson-01", order: 5, chinese: "他很开心。", pinyin: "Tā hěn kāixīn.", english: "He is very happy.", image: "assets/images/story-05.jpg", audio: "assets/audio/story-05.mp3" },

    { lessonId: "lesson-02", order: 1, chinese: "今天天气真好！", pinyin: "Jīntiān tiānqì zhēn hǎo!", english: "The weather is really nice today!", image: "assets/images/story2-01.svg", audio: "assets/audio/story2-01.mp3" },
    { lessonId: "lesson-02", order: 2, chinese: "小明去水果市场。", pinyin: "Xiǎomíng qù shuǐguǒ shìchǎng.", english: "Xiaoming goes to the fruit market.", image: "assets/images/story2-02.svg", audio: "assets/audio/story2-02.mp3" },
    { lessonId: "lesson-02", order: 3, chinese: "市场里有很多新鲜的红苹果。", pinyin: "Shìchǎng lǐ yǒu hěn duō xīnxiān de hóng píngguǒ.", english: "There are many fresh red apples in the market.", image: "assets/images/story2-03.svg", audio: "assets/audio/story2-03.mp3" },
    { lessonId: "lesson-02", order: 4, chinese: "他买了三个大苹果。", pinyin: "Tā mǎi le sān gè dà píngguǒ.", english: "He bought three big apples.", image: "assets/images/story2-04.svg", audio: "assets/audio/story2-04.mp3" },
    { lessonId: "lesson-02", order: 5, chinese: "苹果又甜又好吃，他真开心！", pinyin: "Píngguǒ yòu tián yòu hǎochī, tā zhēn kāixīn!", english: "The apples are sweet and delicious, he is really happy!", image: "assets/images/story2-05.svg", audio: "assets/audio/story2-05.mp3" }
  ];
}

















/* =========================================================
   AUDIO FEEDBACK SOUNDS (QUIZ / EXERCISES)
========================================================= */

function playFeedbackSound(isCorrect) {
  try {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) {
      return;
    }

    const ctx = new AudioContextClass();
    const now = ctx.currentTime;

    if (isCorrect) {
      // Pleasant rising chime (D5 -> A5)
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = "sine";
      osc.frequency.setValueAtTime(587.33, now);
      osc.frequency.setValueAtTime(880.00, now + 0.12);

      gain.gain.setValueAtTime(0.18, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.45);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start(now);
      osc.stop(now + 0.45);
    } else {
      // Gentle soft descending tone (400Hz -> 310Hz)
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = "sine";
      osc.frequency.setValueAtTime(400, now);
      osc.frequency.setValueAtTime(310, now + 0.14);

      gain.gain.setValueAtTime(0.14, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.38);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start(now);
      osc.stop(now + 0.38);
    }
  } catch (e) {
    /* AudioContext blocked or unsupported */
  }
}


function showToneAudioFallbackNotice(message, isError = false) {
  const fallbackEl = document.getElementById("toneAudioFallback");
  if (!fallbackEl) {
    return;
  }
  fallbackEl.textContent = message;
  fallbackEl.className = isError
    ? "tone-audio-fallback tone-audio-error"
    : "tone-audio-fallback tone-audio-notice";
  fallbackEl.style.display = "block";
  setTimeout(() => {
    if (fallbackEl) {
      fallbackEl.style.display = "none";
    }
  }, 4000);
}


/* =========================================================
   PLAY AUDIO FROM EXCEL
========================================================= */

function playExcelAudio(
  audioPath,
  button,
  defaultText = "▶ Play",
  playingText = "⏸ Playing...",
  fallbackText = ""
) {

  /*
    If this button is already playing, clicking it stops audio.
  */
  if (button && button.classList.contains("playing")) {
    stopAllAudio();
    return;
  }

  /*
    Stop currently playing audio and cancel speech
  */
  stopAllAudio();

  /*
    If there is no audio path, use speech fallback.
  */
  if (!hasAudio(audioPath)) {
    if (fallbackText && button) {
      showToneAudioFallbackNotice("Playing via speech synthesis fallback...");
      speakChinese(fallbackText, button);
    } else {
      showToneAudioFallbackNotice("Audio unavailable for this item.", true);
    }
    return;
  }

  if (window.LinguaAudio && typeof window.LinguaAudio.playFile === "function") {
    const resolvedUrl = backendAssetUrl(audioPath);
    if (button) {
      button.textContent = "⏳ Loading…";
      button.classList.add("playing", "is-loading");
      button.setAttribute("aria-busy", "true");
    }
    window.LinguaAudio.playFile(
      resolvedUrl,
      fallbackText,
      (mode) => {
        if (button) {
          button.classList.remove("is-loading");
          button.textContent = mode === "tts" ? "🔊 Voice…" : playingText;
        }
      },
      () => {
        if (button) {
          button.textContent = defaultText;
          button.classList.remove("playing", "is-loading");
          button.removeAttribute("aria-busy");
          button.disabled = false;
        }
      },
      {
        slowTimeoutMs: 4500,
        onLoading: () => {
          if (button) {
            button.textContent = "⏳ Loading…";
            button.classList.add("is-loading");
          }
        },
        onFallback: (reason) => {
          if (reason === "slow") {
            showToneAudioFallbackNotice("Slow network — switched to Mandarin voice fallback.");
          } else if (reason === "error") {
            showToneAudioFallbackNotice("Audio clip unavailable — using Mandarin voice fallback.");
          }
        }
      }
    );
    return;
  }

  const audio =
    window.LinguaBackend && typeof window.LinguaBackend.createAudioWithFallback === "function"
      ? window.LinguaBackend.createAudioWithFallback(audioPath)
      : new Audio(backendAssetUrl(audioPath));

  if (button) {
    button.textContent =
      playingText;

    button.classList.add(
      "playing"
    );

    button.setAttribute(
      "aria-busy",
      "true"
    );
  }

  const resetButton = () => {
    if (button) {
      button.textContent =
        defaultText;

      button.classList.remove(
        "playing",
        "is-loading"
      );

      button.removeAttribute(
        "aria-busy"
      );

      button.disabled = false;
    }
    if (window.linguaPathCurrentAudio === audio) {
      window.linguaPathCurrentAudio = null;
    }
  };

  audio.addEventListener(
    "ended",
    resetButton
  );

  audio.addEventListener(
    "error",
    () => {
      console.warn(
        "Could not play audio:",
        audioPath
      );

      if (fallbackText && button) {
        showToneAudioFallbackNotice("Audio file missing; switching to speech synthesis...");
        speakChinese(
          fallbackText,
          button
        );
      } else {
        resetButton();
        showToneAudioFallbackNotice("Audio playback failed.", true);
      }
    }
  );

  audio.play()
    .catch(error => {
      console.warn(
        "Audio playback was blocked or failed:",
        error
      );

      if (fallbackText && button) {
        showToneAudioFallbackNotice("Audio playback blocked; using speech synthesis...");
        speakChinese(
          fallbackText,
          button
        );
      } else {
        resetButton();
        showToneAudioFallbackNotice("Audio playback blocked by browser.", true);
      }
    });

  /*
    Store reference so other audio can stop it.
  */
  window.linguaPathCurrentAudio =
    audio;
}


/* =========================================================
   STOP CURRENT AUDIO
========================================================= */

function stopAllAudio() {

  if (window.LinguaAudio && typeof window.LinguaAudio.stop === "function") {
    try {
      window.LinguaAudio.stop();
    } catch (_) {}
  }

  if ("speechSynthesis" in window) {
    try {
      window.speechSynthesis.cancel();
    } catch (e) {}
  }

  if (
    window.linguaPathCurrentAudio
  ) {

    try {

      window.linguaPathCurrentAudio.pause();

      window.linguaPathCurrentAudio.currentTime = 0;

    } catch (error) {

      console.warn(
        "Could not stop audio.",
        error
      );

    }


    window.linguaPathCurrentAudio =
      null;
  }


  /*
    Reset any playing button.
  */

  document
    .querySelectorAll(
      ".audio-button.playing, " +
      ".conversation-audio-button.playing, " +
      ".card-audio-btn.playing, " +
      "#reviewPronounceBtn.playing"
    )
    .forEach(button => {

      button.textContent =
        button.classList.contains("card-audio-btn")
          ? "🔊 Pronounce"
          : button.id === "reviewPronounceBtn"
          ? "Pronounce"
          : "▶ Play";

      button.classList.remove(
        "playing",
        "is-loading"
      );

      button.removeAttribute(
        "aria-busy"
      );

      button.disabled = false;

    });
}


/* =========================================================
   SPEECH SYNTHESIS FALLBACK
========================================================= */

function speakChinese(
  text,
  button
) {

  stopAllAudio();

  if (window.LinguaAudio) {
    if (button) {
      button.textContent = "⏸ Speaking...";
      button.classList.add("playing");
      button.setAttribute("aria-busy", "true");
      button.disabled = true;
    }
    window.LinguaAudio.speak(
      text,
      () => {},
      () => {
        if (button) {
          button.textContent = "▶ Play";
          button.classList.remove("playing");
          button.removeAttribute("aria-busy");
          button.disabled = false;
        }
      }
    );
    return;
  }

  if (!("speechSynthesis" in window)) {
    showToneAudioFallbackNotice("Speech synthesis is not supported in this browser.", true);
    return;
  }

  try {
    window.speechSynthesis.cancel();
  } catch (e) {}

  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = "zh-CN";
  utterance.rate = 0.85;
  utterance.pitch = 1;

  if (button) {
    button.textContent = "⏸ Speaking...";
    button.classList.add("playing");
    button.setAttribute("aria-busy", "true");
    button.disabled = true;
  }

  const resetSpeechButton = () => {
    if (button) {
      button.textContent = "▶ Play";
      button.classList.remove("playing");
      button.removeAttribute("aria-busy");
      button.disabled = false;
    }
  };

  utterance.onend = resetSpeechButton;
  utterance.onerror = () => {
    resetSpeechButton();
    showToneAudioFallbackNotice("Speech synthesis encountered an error.", true);
  };

  window.speechSynthesis.speak(utterance);
}


/* =========================================================
   LESSON PROGRESS TRACKING (LOCALSTORAGE PERSISTENCE)
========================================================= */

function getAllLessonProgress() {
  if (!isAuthenticatedMember()) return {};
  try {
    const raw = localStorage.getItem(getScopedProgressKey());
    return raw ? JSON.parse(raw) : {};
  } catch (e) {
    return {};
  }
}

function getUnifiedProgressSummarySafe() {
  if (isAuthenticatedMember() && window.LinguaAuth && typeof window.LinguaAuth.getProgressSummary === "function") {
    return window.LinguaAuth.getProgressSummary();
  }
  return null;
}

function getLessonProgress(lessonId) {
  if (!isAuthenticatedMember()) {
    return { completed: false, percent: 0 };
  }
  const all = getAllLessonProgress();
  const cleanId = String(lessonId || "").trim();
  const normId = cleanId.toLowerCase();
  const localItem = all[cleanId] || { completed: false, percent: 0 };
  if (window.LinguaAuth && typeof window.LinguaAuth.isLessonCompleted === "function") {
    const cloudCompleted = window.LinguaAuth.isLessonCompleted(cleanId);
    if (cloudCompleted) {
      return { ...localItem, completed: true, percent: 100 };
    }
    let cloudPct = 0;
    if (typeof window.LinguaAuth.getLessonProgressMap === "function") {
      const lpMap = window.LinguaAuth.getLessonProgressMap() || {};
      const matchedKey = Object.keys(lpMap).find((k) => String(k || "").trim().toLowerCase() === normId);
      const entry = matchedKey ? lpMap[matchedKey] : null;
      if (entry && typeof entry === "object") {
        if (entry.isCompleted || Number(entry.progressPct) >= 100) {
          return { ...localItem, completed: true, percent: 100 };
        }
        cloudPct = Math.max(0, Math.min(99, Math.round(Number(entry.progressPct) || 0)));
      }
    }
    const localPct = localItem.percent >= 100 ? 0 : (localItem.percent || 0);
    return {
      ...localItem,
      completed: false,
      percent: Math.max(cloudPct, localPct)
    };
  }
  return localItem;
}

function saveLessonProgress(lessonId, percent, completed) {
  if (!isAuthenticatedMember()) return;
  const cleanId = String(lessonId || "").trim();
  const all = getAllLessonProgress();
  const isDone = Boolean(completed || percent >= 100);
  all[cleanId] = {
    percent: isDone ? 100 : Math.min(100, Math.max(0, percent)),
    completed: isDone,
    lastUpdated: Date.now()
  };
  try {
    if (window.LinguaAuth && typeof window.LinguaAuth.recordLessonCompletedProgress === "function") {
      if (isDone) {
        window.LinguaAuth.recordLessonCompletedProgress(cleanId, true).catch(() => {});
      } else if (completed === false) {
        window.LinguaAuth.recordLessonCompletedProgress(cleanId, false).catch(() => {});
      }
    }
    localStorage.setItem(getScopedProgressKey(), JSON.stringify(all));
    updateHeaderStreakUI();
    updateUserLevelUI();
    if (typeof updateReminderGoalStatusUI === "function") {
      updateReminderGoalStatusUI();
    }
    if (window.LinguaAuthUI && typeof window.LinguaAuthUI.syncMemberMenuTools === "function") {
      window.LinguaAuthUI.syncMemberMenuTools();
    }
  } catch (e) {
    console.warn("Could not save progress:", e);
  }
}

function toggleLessonCompletion(lessonId) {
  if (!isAuthenticatedMember()) {
    if (window.LinguaAuthUI && typeof window.LinguaAuthUI.openAuthModal === "function") {
      window.LinguaAuthUI.openAuthModal("signin");
    }
    if (window.LinguaAuthUI && typeof window.LinguaAuthUI.showToast === "function") {
      window.LinguaAuthUI.showToast("Please sign in to mark lessons complete and track your streak.", "info");
    }
    return;
  }
  const cleanId = String(lessonId || "").trim();
  const current = getLessonProgress(cleanId);
  const newCompleted = !current.completed;
  const newPercent = newCompleted ? 100 : 0;
  saveLessonProgress(cleanId, newPercent, newCompleted);
  renderLearningHub();

  if (newCompleted) {
    const lesson = (lessonData || []).find((l) => {
      const lid = l.id || l.lessonId || l.lesson_id;
      return String(lid).trim().toLowerCase() === cleanId.toLowerCase();
    });
    const lessonTitle = lesson
      ? (lesson.title ? `${lesson.title} (${lesson.chineseTitle || ""})` : cleanId)
      : cleanId;
    showCompletionModal(lessonTitle, cleanId);
  }
}

function getTotalCompletedLessonsCount() {
  if (!isAuthenticatedMember()) return 0;
  const summary = getUnifiedProgressSummarySafe();
  if (summary) return summary.totalCompleted;
  if (window.LinguaAuth && typeof window.LinguaAuth.getUserProgress === "function") {
    const cloud = window.LinguaAuth.getUserProgress();
    if (cloud && Array.isArray(cloud.completedLessonIds)) {
      return cloud.completedLessonIds.length;
    }
  }
  return 0;
}

let lastCompletionModalContext = null;

function refreshOpenCompletionModal() {
  const modal = document.getElementById("completionModal");
  if (!modal || !modal.classList.contains("active") || !lastCompletionModalContext) return;
  showCompletionModal(lastCompletionModalContext.lessonTitle, lastCompletionModalContext.lessonId);
}

function showCompletionModal(lessonTitle, lessonId) {
  const modal = document.getElementById("completionModal");
  if (!modal) return;

  lastCompletionModalContext = { lessonTitle, lessonId };

  const summary = getUnifiedProgressSummarySafe();
  const isMember = Boolean(summary && summary.isSignedIn);
  const count = isMember ? summary.totalCompleted : 0;
  const streakCount = isMember ? summary.currentStreak : 0;
  const levelInfo = isMember && summary.rank ? summary.rank : getUserLevelInfo(0);

  const statsBox = modal.querySelector(".completion-stats-box");
  if (statsBox) {
    statsBox.style.display = isMember ? "" : "none";
  }

  const titleEl = document.getElementById("completionLessonTitle");
  if (titleEl) {
    titleEl.textContent = lessonTitle ? `You completed ${lessonTitle}!` : "You completed this lesson!";
  }

  const countEl = document.getElementById("completionTotalCount");
  if (countEl) {
    countEl.textContent = String(count);
  }

  const streakEl = document.getElementById("completionStreakCount");
  if (streakEl) {
    streakEl.textContent = `${streakCount} ${streakCount === 1 ? "Day" : "Days"}`;
  }

  const rankIconEl = document.getElementById("completionRankIcon");
  if (rankIconEl) {
    rankIconEl.textContent = levelInfo.icon;
  }

  const rankValEl = document.getElementById("completionRankValue");
  if (rankValEl) {
    rankValEl.textContent = `${levelInfo.rank}`;
  }

  const statusEl = document.getElementById("completionStatusMessage");
  if (statusEl) {
    if (!isMember) {
      statusEl.textContent = "Sign in to track your Daily Streak, Total Completed lessons, and Learning Rank!";
    } else if (levelInfo.nextRequired === null) {
      statusEl.textContent = `🌟 Amazing achievement! You've completed ${count} ${count === 1 ? "lesson" : "lessons"} and reached ${levelInfo.rank} (${levelInfo.chineseRank}) rank! Keep up your streak!`;
    } else {
      const needed = Math.max(1, levelInfo.nextRequired - count);
      const nextLabel = levelInfo.nextRankLabel || String(levelInfo.nextRankName || "Next").replace(/^Next:\s*/i, "");
      statusEl.textContent = `You've completed ${count} ${count === 1 ? "lesson" : "lessons"}. Current rank: ${levelInfo.rank} (${levelInfo.chineseRank}) — complete ${needed} more to reach ${nextLabel}!`;
    }
  }

  const actionsContainer = document.getElementById("completionModalActions");
  if (actionsContainer) {
    let reviewBtn = document.getElementById("completionReviewBtn");
    if (!reviewBtn) {
      reviewBtn = document.createElement("button");
      reviewBtn.type = "button";
      reviewBtn.id = "completionReviewBtn";
      reviewBtn.className = "btn btn-primary";
      reviewBtn.textContent = "⭐ Leave a Lesson Review";
      actionsContainer.prepend(reviewBtn);
    }
    reviewBtn.onclick = () => {
      closeCompletionModal();
      if (window.LinguaReview && typeof window.LinguaReview.openLessonReviewModal === "function") {
        window.LinguaReview.openLessonReviewModal({
          lessonId: lessonId || "lesson",
          title: lessonTitle || "Chinese Lesson",
          audience: "Lesson",
          source: "lessons"
        });
      }
    };
  }

  const primaryBtn = document.getElementById("completionPrimaryBtn");
  if (primaryBtn) {
    primaryBtn.textContent = "Continue Learning";
    primaryBtn.onclick = () => closeCompletionModal();
  }

  modal.classList.add("active");
  modal.setAttribute("aria-hidden", "false");
  document.body.style.overflow = "hidden";
}

function closeCompletionModal() {
  lastCompletionModalContext = null;
  const modal = document.getElementById("completionModal");
  if (!modal) return;
  modal.classList.remove("active");
  modal.setAttribute("aria-hidden", "true");
  document.body.style.overflow = "";
}

function setupCompletionModalListeners() {
  const modal = document.getElementById("completionModal");
  const closeBtn = document.getElementById("closeCompletionModalBtn");
  const secondaryBtn = document.getElementById("completionSecondaryBtn");

  if (closeBtn) {
    closeBtn.addEventListener("click", closeCompletionModal);
  }
  if (secondaryBtn) {
    secondaryBtn.addEventListener("click", closeCompletionModal);
  }
  if (modal) {
    modal.addEventListener("click", (e) => {
      if (e.target === modal) {
        closeCompletionModal();
      }
    });
  }
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && modal && modal.classList.contains("active")) {
      closeCompletionModal();
    }
  });
}


/* =========================================================
   DAILY STREAK COUNTER (LOCALSTORAGE PERSISTENCE)
========================================================= */

const STREAK_STORAGE_KEY = "linguapath_daily_streak";

function getLocalDateString(date = new Date()) {
  const d = new Date(date);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function getDaysDifference(dateStr1, dateStr2) {
  if (!dateStr1 || !dateStr2) return Infinity;
  const d1 = new Date(dateStr1 + "T00:00:00");
  const d2 = new Date(dateStr2 + "T00:00:00");
  const diffTime = d2.getTime() - d1.getTime();
  return Math.round(diffTime / (1000 * 60 * 60 * 24));
}

function getDailyStreakData() {
  const summary = getUnifiedProgressSummarySafe();
  if (!summary || !summary.isSignedIn) {
    return { currentStreak: 0, lastCompletedDate: null, streakDates: [], bestStreak: 0 };
  }
  return {
    currentStreak: summary.currentStreak,
    lastCompletedDate: summary.lastCompletedDate || null,
    streakDates: summary.streakDates || [],
    bestStreak: summary.bestStreak
  };
}

function recordLessonCompletionStreak() {
  if (!isAuthenticatedMember()) {
    return { currentStreak: 0, lastCompletedDate: null, bestStreak: 0 };
  }
  updateHeaderStreakUI();
  updateUserLevelUI();
  if (window.LinguaAuthUI && typeof window.LinguaAuthUI.syncMemberMenuTools === "function") {
    window.LinguaAuthUI.syncMemberMenuTools();
  }
  return getDailyStreakData();
}

function updateHeaderStreakUI() {
  const streakData = getDailyStreakData();
  const countEl = document.getElementById("dailyStreakCount");
  const badgeEl = document.getElementById("dailyStreakBadge");
  const tooltipTitle = document.getElementById("streakTooltipTitle");
  const tooltipDesc = document.getElementById("streakTooltipDesc");

  const streak = streakData.currentStreak;

  if (countEl) {
    countEl.textContent = String(streak);
  }

  if (badgeEl) {
    if (streak > 0) {
      badgeEl.classList.add("is-active");
      badgeEl.setAttribute("aria-label", `Daily Streak: ${streak} ${streak === 1 ? 'day' : 'days'}`);
    } else {
      badgeEl.classList.remove("is-active");
      badgeEl.setAttribute("aria-label", "Daily Streak: 0 days. Complete a lesson today to start!");
    }
  }

  if (tooltipTitle && tooltipDesc) {
    const today = getLocalDateString();
    const isCompletedToday = streakData.lastCompletedDate === today;

    if (streak > 0) {
      tooltipTitle.textContent = `🔥 ${streak}-Day Streak!`;
      if (isCompletedToday) {
        tooltipDesc.textContent = `You completed a lesson today! Come back tomorrow to keep the flame alive. (Best: ${streakData.bestStreak || streak} days)`;
      } else {
        tooltipDesc.textContent = `Complete a lesson today to extend your streak to ${streak + 1} days!`;
      }
    } else {
      tooltipTitle.textContent = "🔥 Start Your Daily Streak";
      tooltipDesc.textContent = "Complete any lesson today to ignite your streak!";
    }
  }
}

function setupStreakBadgeInteractions() {
  const badgeEl = document.getElementById("dailyStreakBadge");
  if (!badgeEl) return;

  badgeEl.addEventListener("click", (e) => {
    e.stopPropagation();
    badgeEl.classList.toggle("show-tooltip");
  });

  document.addEventListener("click", (e) => {
    if (!badgeEl.contains(e.target)) {
      badgeEl.classList.remove("show-tooltip");
    }
  });

  window.addEventListener("storage", (e) => {
    if (e.key === STREAK_STORAGE_KEY || e.key === "linguapath_lesson_progress") {
      updateHeaderStreakUI();
      updateUserLevelUI();
    }
  });
}


/* =========================================================
   USER LEVEL & RANK PROGRESSION SYSTEM (Novice, Scholar, Master)
========================================================= */

const USER_LEVEL_DEFINITIONS = [
  { level: 1, rank: "Novice", chineseRank: "初学者", minCompleted: 0, icon: "🌱", class: "rank-novice", nextRequired: 1 },
  { level: 2, rank: "Scholar", chineseRank: "学者", minCompleted: 1, icon: "📚", class: "rank-scholar", nextRequired: 2 },
  { level: 3, rank: "Master", chineseRank: "大师", minCompleted: 2, icon: "👑", class: "rank-master", nextRequired: null }
];

function getUserLevelInfo(completedCount) {
  const isMember = isAuthenticatedMember();
  const count = !isMember
    ? 0
    : typeof completedCount === "number"
      ? completedCount
      : getTotalCompletedLessonsCount();
  if (window.LinguaAuth && typeof window.LinguaAuth.getRankInfo === "function") {
    return window.LinguaAuth.getRankInfo(count);
  }
  let current = USER_LEVEL_DEFINITIONS[0];
  for (let i = USER_LEVEL_DEFINITIONS.length - 1; i >= 0; i--) {
    if (count >= USER_LEVEL_DEFINITIONS[i].minCompleted) {
      current = USER_LEVEL_DEFINITIONS[i];
      break;
    }
  }

  let progressPercent = 100;
  let progressText = "Maximum Rank Achieved!";
  let nextRankName = "Max Rank";

  if (current.nextRequired !== null) {
    const prevMin = current.minCompleted;
    const nextReq = current.nextRequired;
    const numerator = Math.max(0, count - prevMin);
    const denominator = Math.max(1, nextReq - prevMin);
    progressPercent = Math.min(100, Math.round((numerator / denominator) * 100));
    progressText = `${count} / ${nextReq} completed`;
    const nextDef = USER_LEVEL_DEFINITIONS.find((d) => d.minCompleted === current.nextRequired);
    nextRankName = nextDef ? `Next: ${nextDef.rank}` : "Next Rank";
  }

  return {
    ...current,
    count,
    progressPercent,
    progressText,
    nextRankName
  };
}

function updateUserLevelUI() {
  const summary = getUnifiedProgressSummarySafe();
  const isMember = Boolean(summary && summary.isSignedIn);
  const count = isMember ? summary.totalCompleted : 0;
  const info = isMember && summary.rank ? summary.rank : getUserLevelInfo(0);

  const badgeEl = document.getElementById("userLevelBadge");
  const iconEl = document.getElementById("userLevelIcon");
  const rankEl = document.getElementById("userLevelRank");
  const subEl = document.getElementById("userLevelSubtitle");
  const tooltipTitle = document.getElementById("levelTooltipTitle");
  const tooltipChinese = document.getElementById("levelTooltipChinese");
  const tooltipDesc = document.getElementById("levelTooltipDesc");
  const progressBar = document.getElementById("levelProgressBar");
  const progressText = document.getElementById("levelProgressText");
  const nextRankEl = document.getElementById("levelNextRank");

  if (badgeEl) {
    badgeEl.classList.remove("rank-novice", "rank-scholar", "rank-master");
    badgeEl.classList.add(info.class);
    badgeEl.setAttribute("aria-label", `User Level: ${info.rank} (Level ${info.level})`);
    badgeEl.setAttribute("title", `User Learning Rank: ${info.rank} (${info.chineseRank})`);
  }

  if (iconEl) iconEl.textContent = info.icon;
  if (rankEl) rankEl.textContent = info.rank;
  if (subEl) subEl.textContent = `Lvl ${info.level}`;

  if (tooltipTitle) tooltipTitle.textContent = `${info.icon} ${info.rank} (Level ${info.level})`;
  if (tooltipChinese) tooltipChinese.textContent = info.chineseRank;

  if (tooltipDesc) {
    if (info.nextRequired !== null) {
      const needed = Math.max(1, info.nextRequired - count);
      tooltipDesc.textContent = `Complete ${needed} more ${needed === 1 ? "lesson" : "lessons"} to reach ${info.nextRankName.replace("Next: ", "")} rank!`;
    } else {
      tooltipDesc.textContent = "Congratulations! You have reached Master rank by completing all available lessons!";
    }
  }

  if (progressBar) {
    progressBar.style.width = `${info.progressPercent}%`;
  }
  if (progressText) {
    progressText.textContent = info.progressText;
  }
  if (nextRankEl) {
    nextRankEl.textContent = info.nextRankName;
  }
}

function setupUserLevelInteractions() {
  const badgeEl = document.getElementById("userLevelBadge");
  if (!badgeEl) return;

  badgeEl.addEventListener("click", (e) => {
    e.stopPropagation();
    badgeEl.classList.toggle("show-tooltip");
  });

  document.addEventListener("click", (e) => {
    if (!badgeEl.contains(e.target)) {
      badgeEl.classList.remove("show-tooltip");
    }
  });
}


/* =========================================================
   DAILY STUDY REMINDER & BROWSER NOTIFICATION SYSTEM
========================================================= */

const DAILY_REMINDER_STORAGE_KEY = "linguapath_daily_reminder";

function getDailyReminderSettings() {
  if (!isAuthenticatedMember()) {
    return { enabled: false, time: "18:00", lastNotifiedDate: null };
  }
  const cloud = window.LinguaAuth.getUserProgress();
  if (cloud) {
    return {
      enabled: cloud.reminderEnabled !== false,
      time: cloud.reminderTime || "18:00",
      lastNotifiedDate: cloud.lastNotifiedDate || null
    };
  }
  return { enabled: true, time: "18:00", lastNotifiedDate: null };
}

function saveDailyReminderSettings(settings) {
  if (!isAuthenticatedMember()) return;
  if (window.LinguaAuth && typeof window.LinguaAuth.saveReminderPreferences === "function") {
    window.LinguaAuth.saveReminderPreferences({
      enabled: settings.enabled,
      time: settings.time,
      lastNotifiedDate: settings.lastNotifiedDate || ""
    }).catch(() => {});
  }
  updateReminderBellUI();
  updateReminderGoalStatusUI();
}

function hasCompletedDailyGoalToday() {
  const summary = getUnifiedProgressSummarySafe();
  if (summary) {
    return Boolean(summary.completedToday);
  }
  return false;
}

function formatReminderTimeDisplay(timeStr) {
  if (!timeStr) return "06:00 PM";
  const [hStr, mStr] = timeStr.split(":");
  let h = parseInt(hStr, 10);
  const m = mStr || "00";
  const ampm = h >= 12 ? "PM" : "AM";
  h = h % 12;
  h = h ? h : 12;
  const displayH = String(h).padStart(2, "0");
  return `${displayH}:${m} ${ampm}`;
}

async function requestBrowserNotificationPermission(onResult) {
  if (window.LinguaReminder && typeof window.LinguaReminder.requestPermission === "function") {
    const res = await window.LinguaReminder.requestPermission();
    const status = typeof res === "string" ? res : (res?.permission || res?.mode || "unsupported");
    if (typeof onResult === "function") onResult(status);
    return status;
  }
  if (typeof onResult === "function") onResult("unsupported");
  return "unsupported";
}

function sendBrowserNotification(title, options = {}) {
  if (window.LinguaReminder && typeof window.LinguaReminder.sendNotification === "function") {
    const result = window.LinguaReminder.sendNotification(title, options);
    return !!(result && result.sentNative);
  }
  showInAppReminderToast(
    title,
    options.body || "Keep your learning streak going! Complete today's Chinese lesson.",
    options.url || "index.html#lessons"
  );
  return false;
}

function showInAppReminderToast(title, message, actionUrl) {
  if (window.LinguaReminder && typeof window.LinguaReminder.showInAppReminderToast === "function") {
    window.LinguaReminder.showInAppReminderToast(title, message, actionUrl);
    return;
  }
  const container = document.getElementById("reminderToastContainer");
  if (!container) return;

  const toast = document.createElement("div");
  toast.className = "reminder-toast";
  toast.setAttribute("role", "alert");
  toast.innerHTML = `
    <div class="reminder-toast-icon">🔔</div>
    <div class="reminder-toast-content">
      <div class="reminder-toast-title">${escapeHTML(title)}</div>
      <div class="reminder-toast-body">${escapeHTML(message)}</div>
      ${actionUrl ? `<a href="${actionUrl}" class="reminder-toast-action">Start Lesson →</a>` : ""}
    </div>
    <button type="button" class="reminder-toast-close" aria-label="Dismiss">✕</button>
  `;

  const closeBtn = toast.querySelector(".reminder-toast-close");
  const dismiss = () => {
    toast.classList.add("toast-hiding");
    setTimeout(() => toast.remove(), 260);
  };

  if (closeBtn) closeBtn.onclick = dismiss;
  const actionBtn = toast.querySelector(".reminder-toast-action");
  if (actionBtn) {
    actionBtn.addEventListener("click", () => {
      dismiss();
    });
  }

  container.appendChild(toast);

  setTimeout(() => {
    if (toast.parentNode) dismiss();
  }, 7500);
}

function checkAndTriggerDailyReminder() {
  if (window.LinguaReminder && typeof window.LinguaReminder.checkAndTrigger === "function") {
    window.LinguaReminder.checkAndTrigger();
  }
}

function startDailyReminderScheduler() {
  if (window.LinguaReminder && typeof window.LinguaReminder.startScheduler === "function") {
    window.LinguaReminder.startScheduler();
  }
}

function updateReminderBellUI() {
  const settings = getDailyReminderSettings();
  const dot = document.getElementById("reminderStatusDot");
  const bellBtn = document.getElementById("reminderBellBtn");

  if (dot) {
    if (settings.enabled) {
      dot.classList.add("active");
    } else {
      dot.classList.remove("active");
    }
  }

  if (bellBtn) {
    const formatted = formatReminderTimeDisplay(settings.time);
    if (settings.enabled) {
      bellBtn.setAttribute("title", `Daily Study Reminder active for ${formatted}. Click to change settings.`);
    } else {
      bellBtn.setAttribute("title", "Daily Study Reminder is paused. Click to enable.");
    }
  }
}

function updatePermissionCardUI() {
  if (window.LinguaReminder && typeof window.LinguaReminder.updatePermissionCardUI === "function") {
    window.LinguaReminder.updatePermissionCardUI();
  }
}

function updateReminderGoalStatusUI() {
  const statusCard = document.getElementById("reminderGoalStatus");
  const icon = document.getElementById("goalStatusIcon");
  const title = document.getElementById("goalStatusTitle");
  const desc = document.getElementById("goalStatusDesc");
  if (!statusCard) return;

  const isCompleted = hasCompletedDailyGoalToday();
  const settings = getDailyReminderSettings();
  const formattedTime = formatReminderTimeDisplay(settings.time);

  if (isCompleted) {
    if (icon) icon.textContent = "🎉";
    if (title) title.textContent = "Daily Goal Completed!";
    if (desc) desc.textContent = "Great job! You've already completed a lesson today. Your daily streak is safe!";
  } else {
    if (icon) icon.textContent = "⏳";
    if (title) title.textContent = "Daily Goal Pending";
    if (desc) {
      if (settings.enabled) {
        desc.textContent = `While JiedeEdu is open, you'll be prompted at ${formattedTime} if you haven't finished a lesson today.`;
      } else {
        desc.textContent = "No lesson completed yet today. Enable the reminder above or add a daily calendar alert!";
      }
    }
  }
}

function openReminderModal() {
  if (window.LinguaReminder && typeof window.LinguaReminder.openModal === "function") {
    window.LinguaReminder.openModal();
  }
}

function closeReminderModal() {
  if (window.LinguaReminder && typeof window.LinguaReminder.closeModal === "function") {
    window.LinguaReminder.closeModal();
  }
}

function setupReminderUI() {
  // Reminder setup & .ics controls live exclusively in Account Settings;
  // quiet background scheduling is managed centrally by window.LinguaReminder.
  updateReminderBellUI();
  window.addEventListener("storage", (e) => {
    if (e.key === DAILY_REMINDER_STORAGE_KEY) {
      updateReminderBellUI();
    }
  });
}


/* =========================================================
   SEARCH & FILTER STATE
========================================================= */

let activeSearchQuery = "";
let activeTopicFilter = "all";
let searchFilterInitialized = false;

function setupSearchAndFilter() {
  if (searchFilterInitialized) {
    return;
  }

  const searchInput = document.getElementById("lessonSearchInput");
  const clearBtn = document.getElementById("clearSearchBtn");
  const keywordChips = document.querySelectorAll(".keyword-chip");

  if (!searchInput) {
    return;
  }

  searchFilterInitialized = true;

  // Real-time search filter input
  searchInput.addEventListener("input", (e) => {
    activeSearchQuery = String(e.target.value || "").trim();

    if (clearBtn) {
      clearBtn.style.display = activeSearchQuery ? "inline-flex" : "none";
    }

    renderLearningHub();
  });

  // Clear on Escape key
  searchInput.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      clearSearch();
    }
  });

  // Clear button click
  if (clearBtn) {
    clearBtn.addEventListener("click", () => {
      clearSearch();
    });
  }

  // Quick topic filter chips
  keywordChips.forEach((chip) => {
    chip.addEventListener("click", () => {
      const topic = chip.getAttribute("data-filter") || "all";
      activeTopicFilter = topic === "favorites" ? "all" : topic;

      keywordChips.forEach((c) => c.classList.remove("active"));
      chip.classList.add("active");

      renderLearningHub();
    });
  });
}

function clearSearch() {
  activeSearchQuery = "";
  const searchInput = document.getElementById("lessonSearchInput");
  const clearBtn = document.getElementById("clearSearchBtn");

  if (searchInput) {
    searchInput.value = "";
    searchInput.focus();
  }

  if (clearBtn) {
    clearBtn.style.display = "none";
  }

  renderLearningHub();
}

function resetAllFilters() {
  activeSearchQuery = "";
  activeTopicFilter = "all";

  const searchInput = document.getElementById("lessonSearchInput");
  const clearBtn = document.getElementById("clearSearchBtn");
  const keywordChips = document.querySelectorAll(".keyword-chip");

  if (searchInput) {
    searchInput.value = "";
  }

  if (clearBtn) {
    clearBtn.style.display = "none";
  }

  keywordChips.forEach((chip) => {
    if (chip.getAttribute("data-filter") === "all") {
      chip.classList.add("active");
    } else {
      chip.classList.remove("active");
    }
  });

  renderLearningHub();
}

function applySearchSuggestion(term) {
  activeSearchQuery = term;
  const searchInput = document.getElementById("lessonSearchInput");
  const clearBtn = document.getElementById("clearSearchBtn");

  if (searchInput) {
    searchInput.value = term;
    searchInput.focus();
  }

  if (clearBtn) {
    clearBtn.style.display = "inline-flex";
  }

  renderLearningHub();
}


/* =========================================================
   LEARNING HUB (WITH INSTANT SEARCH & TOPIC FILTERING)
========================================================= */

function parseHomeLessonShowInLessonPage(row) {
  if (!row || typeof row !== "object") return false;
  const raw =
    row.showInLessonPage !== undefined
      ? row.showInLessonPage
      : row.show_in_lesson_page !== undefined
      ? row.show_in_lesson_page
      : row["Show In Lesson Page"];
  if (raw !== undefined && raw !== null && String(raw).trim() !== "") {
    if (typeof raw === "boolean") return raw;
    if (typeof raw === "number") return raw !== 0;
    const s = String(raw).trim().toLowerCase();
    if (s === "false" || s === "0" || s === "no" || s === "off" || s === "hidden" || s === "draft") return false;
    if (s === "true" || s === "1" || s === "yes" || s === "on" || s === "visible" || s === "published") return true;
  }
  const lid = String(row.id || row.lessonId || row.lesson_id || "").trim();
  const catMap = window.LinguaAuth?.getState?.()?.lessonCatalog || null;
  if (lid && catMap) {
    const catEntry = catMap[lid] || catMap[lid.replace(/[^a-zA-Z0-9_\-]+/g, "-")];
    if (catEntry && typeof catEntry.showInLessonPage === "boolean") {
      return catEntry.showInLessonPage;
    }
  }
  return true;
}

function homeCourseKeySlug(name) {
  return String(name || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "");
}

function getHomeSiteConfigForVisibility() {
  if (window.LinguaAuth && typeof window.LinguaAuth.getSiteConfig === "function") {
    const cfg = window.LinguaAuth.getSiteConfig();
    if (cfg && typeof cfg === "object") return cfg;
  }
  if (typeof cachedHomeSiteConfig !== "undefined" && cachedHomeSiteConfig && typeof cachedHomeSiteConfig === "object") {
    return cachedHomeSiteConfig;
  }
  try {
    if (typeof window !== "undefined" && window.__INITIAL_SITE_CONFIG_CACHE__ && typeof window.__INITIAL_SITE_CONFIG_CACHE__ === "object") {
      return window.__INITIAL_SITE_CONFIG_CACHE__;
    }
    const pubRaw = localStorage.getItem("linguapath_pub_cache_site_config_v1");
    if (pubRaw) {
      const p = JSON.parse(pubRaw);
      if (p?.config) return p.config;
    }
    const rawCfg = localStorage.getItem("linguapath_site_config_v1");
    if (rawCfg) return JSON.parse(rawCfg);
  } catch (_) {}
  return null;
}

function isHomeLessonVisibleToStudents(row) {
  if (!row || typeof row !== "object") return false;
  if (!parseHomeLessonShowInLessonPage(row)) return false;
  const courseName =
    window.LinguaAuth && typeof window.LinguaAuth.getLessonCourseName === "function"
      ? window.LinguaAuth.getLessonCourseName(row)
      : String(row.course || row.courseName || row.category || "HSK 2").trim();
  const courseSlug = homeCourseKeySlug(courseName);
  if (!courseSlug) return true;
  const cfg = getHomeSiteConfigForVisibility();
  const hiddenList = Array.isArray(cfg?.hiddenCourses) ? cfg.hiddenCourses : [];
  return !hiddenList.some((c) => homeCourseKeySlug(c) === courseSlug);
}

function renderLearningHub() {
  const container = document.getElementById("lessonGrid");
  const countIndicator = document.getElementById("searchResultsCount");

  if (!container) {
    return;
  }

  // Ensure search listeners are ready
  setupSearchAndFilter();

  container.innerHTML = "";

  const visibleLessonPool = (lessonData || []).filter(isHomeLessonVisibleToStudents);

  if (!visibleLessonPool.length) {
    container.innerHTML = `
      <div class="loading-message">
        No lessons available.
      </div>
    `;
    if (countIndicator) {
      countIndicator.textContent = "No lessons found.";
    }
    return;
  }

  // Inferred keywords dictionary for lessons
  const defaultKeywordsMap = {
    "lesson-01": "morning routine breakfast school happy day get up early 早上 起床 学校 早饭 开心",
    "lesson-02": "fruit market apple shopping fresh sweet delicious red buy 水果 市场 苹果 买 甜 好吃"
  };

  // Filter lessons based on activeSearchQuery and activeTopicFilter
  const queryWords = activeSearchQuery
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  const filteredLessons = visibleLessonPool.filter((row, index) => {
    const rawId = row.id || row.lessonId || `lesson-0${index + 1}`;
    const lessonId = String(rawId).toLowerCase();
    const title = String(row.title || row.name || row.lesson || "");
    const chineseTitle = String(row.chineseTitle || row.chinese_title || row.chinese || "");
    const pinyin = String(row.pinyin || "");
    const meaning = String(row.meaning || "");
    const description = String(row.description || row.english || "");
    const level = String(row.level || row.category || row.section || "Beginner");
    const keywords = String(row.keywords || "");
    const inferred = defaultKeywordsMap[lessonId] || "";

    // 1. Check Topic Filter
    if (activeTopicFilter === "favorites") {
      activeTopicFilter = "all";
    }
    if (activeTopicFilter !== "all") {
      let topicMatches = false;

      if (activeTopicFilter === "morning") {
        topicMatches = /morning|routine|breakfast|起床|早上|早饭|school/.test([title, description, keywords, inferred].join(" ").toLowerCase());
      } else if (activeTopicFilter === "fruit") {
        topicMatches = /fruit|market|apple|shopping|sweet|delicious|水果|苹果|买/.test([title, description, keywords, inferred].join(" ").toLowerCase());
      } else if (activeTopicFilter === "school") {
        topicMatches = /school|学校|xuéxiào/.test([title, description, keywords, inferred].join(" ").toLowerCase());
      } else if (activeTopicFilter === "beginner") {
        topicMatches = /beginner|初级/.test(level.toLowerCase());
      } else {
        topicMatches = [title, chineseTitle, pinyin, meaning, description, level, keywords, inferred].join(" ").toLowerCase().includes(activeTopicFilter.toLowerCase());
      }

      if (!topicMatches) {
        return false;
      }
    }

    // 2. Check Search Query Words (every word must match in combined text)
    if (queryWords.length > 0) {
      const combinedSearchable = [
        title,
        chineseTitle,
        pinyin,
        meaning,
        description,
        level,
        keywords,
        inferred
      ].join(" ").toLowerCase();

      const allWordsMatch = queryWords.every((word) => combinedSearchable.includes(word));
      if (!allWordsMatch) {
        return false;
      }
    }

    return true;
  });

  // Update Result Status Indicator
  if (countIndicator) {
    if (activeSearchQuery && activeTopicFilter !== "all") {
      countIndicator.textContent = `Found ${filteredLessons.length} ${filteredLessons.length === 1 ? "lesson" : "lessons"} matching "${activeSearchQuery}" in topic`;
    } else if (activeSearchQuery) {
      countIndicator.textContent = `Found ${filteredLessons.length} ${filteredLessons.length === 1 ? "lesson" : "lessons"} matching "${activeSearchQuery}"`;
    } else if (activeTopicFilter !== "all") {
      countIndicator.textContent = `Showing ${filteredLessons.length} ${filteredLessons.length === 1 ? "lesson" : "lessons"} for topic`;
    } else {
      countIndicator.textContent = `Showing all ${filteredLessons.length} ${filteredLessons.length === 1 ? "lesson" : "lessons"}`;
    }
  }

  // Handle Empty State
  if (filteredLessons.length === 0) {
    const emptyState = document.createElement("div");
    emptyState.className = "search-empty-state";

    {
      emptyState.innerHTML = `
        <div class="empty-icon">🔍</div>
        <h3>No lessons found</h3>
        <p>We couldn't find any lessons matching "<strong>${escapeHTML(activeSearchQuery || activeTopicFilter)}</strong>".</p>
        <div class="empty-suggestions">
          <span>Try searching:</span>
          <button type="button" class="suggestion-chip" data-search="fruit">🍎 Fruit</button>
          <button type="button" class="suggestion-chip" data-search="morning">🌅 Morning</button>
          <button type="button" class="suggestion-chip" data-search="school">🏫 School</button>
          <button type="button" class="suggestion-chip" data-search="beginner">⭐ Beginner</button>
        </div>
        <button type="button" class="btn btn-secondary reset-search-btn" id="resetSearchBtn">
          Reset Search &amp; Filters
        </button>
      `;

      emptyState.querySelectorAll(".suggestion-chip").forEach((btn) => {
        btn.addEventListener("click", () => {
          const term = btn.getAttribute("data-search") || "";
          applySearchSuggestion(term);
        });
      });

      const resetBtn = emptyState.querySelector("#resetSearchBtn");
      if (resetBtn) {
        resetBtn.addEventListener("click", () => {
          resetAllFilters();
        });
      }
    }

    container.appendChild(emptyState);
    return;
  }

  // Render Lesson Cards
  filteredLessons.forEach((row, index) => {
    const card = document.createElement("article");
    card.className = "lesson-card";

    const lessonId = row.id || row.lessonId || row.lesson_id || `lesson-0${index + 1}`;
    const title = row.title || row.name || row.lesson || `Lesson ${index + 1}`;
    const chineseTitle = row.chineseTitle || row.chinese_title || row.chinese || "";
    const pinyin = row.pinyin || "";
    const meaning = row.meaning || "";
    const description = row.description || row.english || "";
    const level = row.level || row.category || row.section || "Beginner";
    const poster = row.poster || row.image || "assets/images/story-poster.jpg";
    const progress = getLessonProgress(lessonId);
    const isCompleted = progress.completed || (progress.percent >= 100);
    const progressPercent = isCompleted ? 100 : (progress.percent || 0);

    // Determine topic tags for visual display
    let tagList = [];
    if (lessonId.includes("01") || title.toLowerCase().includes("day") || description.toLowerCase().includes("simple story")) {
      tagList = ["🌅 Morning", "🏫 School", "🍳 Routine"];
    } else if (lessonId.includes("02") || title.toLowerCase().includes("fruit") || description.toLowerCase().includes("market")) {
      tagList = ["🍎 Fruit", "🛒 Market", "😋 Delicious"];
    }

    const tagsHtml = tagList.length
      ? `<div class="lesson-keywords">
          ${tagList.map(tag => `<span class="lesson-keyword-badge">${escapeHTML(tag)}</span>`).join("")}
        </div>`
      : "";

    const progressHtml = `
      <div class="lesson-progress-box" data-lesson-id="${escapeHTML(lessonId)}">
        <div class="progress-bar-meta">
          <span class="progress-status-label ${isCompleted ? 'is-completed' : ''}">
            ${isCompleted ? '✓ Completed' : (progressPercent > 0 ? `${progressPercent}% in progress` : '○ Not started')}
          </span>
          <button
            type="button"
            class="progress-toggle-btn ${isCompleted ? 'is-done' : ''}"
            data-lesson-id="${escapeHTML(lessonId)}"
            title="${isCompleted ? 'Mark as incomplete' : 'Mark as complete'}"
            aria-label="${isCompleted ? 'Mark as incomplete' : 'Mark as complete'}"
          >
            ${isCompleted ? '✓ Done' : '○ Mark Done'}
          </button>
        </div>
        <div class="progress-bar-track" role="progressbar" aria-valuenow="${progressPercent}" aria-valuemin="0" aria-valuemax="100">
          <div class="progress-bar-fill ${isCompleted ? 'completed-fill' : ''}" style="width: ${progressPercent}%;"></div>
        </div>
      </div>
    `;

    card.innerHTML = `
      <div class="lesson-card-image">
        ${
          poster
            ? `<img src="${escapeHTML(poster)}" alt="${escapeHTML(title)}" data-fallback-title="${escapeHTML(title || "Chinese Lesson")}" loading="lazy" onerror="window.__lpHandleLessonCardImgError && window.__lpHandleLessonCardImgError(this)">`
            : `<div class="lesson-card-placeholder">文</div>`
        }
      </div>

      <div class="lesson-card-content">
        <span class="lesson-level">
          ⭐ ${escapeHTML(level)}
        </span>

        <h3>
          ${escapeHTML(title)}
        </h3>

        ${
          chineseTitle
            ? `<div class="lesson-chinese-title">${escapeHTML(chineseTitle)}</div>`
            : ""
        }

        ${
          pinyin
            ? `<div class="lesson-pinyin">${escapeHTML(pinyin)}</div>`
            : ""
        }

        ${
          meaning
            ? `<div class="lesson-meaning">${escapeHTML(meaning)}</div>`
            : ""
        }

        ${
          description
            ? `<p class="lesson-description">${escapeHTML(description)}</p>`
            : ""
        }

        ${tagsHtml}

        ${progressHtml}

        <div class="lesson-card-actions">
          <a
            href="lessons.html?lesson=${encodeURIComponent(lessonId)}"
            class="btn btn-primary lesson-button"
          >
            Start Lesson →
          </a>
        </div>
      </div>
    `;

    // Progress toggle button listener
    const progressToggle = card.querySelector(".progress-toggle-btn");
    if (progressToggle) {
      progressToggle.addEventListener("click", (e) => {
        e.stopPropagation();
        e.preventDefault();
        toggleLessonCompletion(lessonId);
      });
    }

    // Card click redirects to unified lesson workspace
    card.addEventListener("click", (e) => {
      if (!e.target.closest("button")) {
        window.location.href = `lessons.html?lesson=${encodeURIComponent(lessonId)}`;
      }
    });

    container.appendChild(card);
  });
}





/* =========================================================
   MOBILE MENU
========================================================= */

function setupMobileMenu() {
  // Handled universally by header.js via document-level event delegation
}


/* =========================================================
   DARK / LIGHT THEME TOGGLE
========================================================= */

function setupThemeToggle() {
  if (window.getLinguaTheme && window.setLinguaTheme) {
    window.setLinguaTheme(window.getLinguaTheme(), false);
    return;
  }
}


/* =========================================================
   WORKBOOK ERROR
========================================================= */

function showWorkbookError() {

  const containers = [
    "lessonGrid"
  ];


  containers.forEach(id => {

    const element =
      document.getElementById(id);

    if (!element) {
      return;
    }


    element.innerHTML = `
      <div class="loading-message">
        Unable to load lesson data.
        Please check that
        <strong>data/lessons.xlsx</strong>
        is available.
      </div>
    `;

  });

}


/* =========================================================
   HELPERS
========================================================= */

function normalizeText(value) {

  return String(value ?? "")
    .trim()
    .toLowerCase();

}


function hasAudio(value) {

  return (
    typeof value === "string" &&
    value.trim() !== ""
  );

}


/* =========================================================
   REVIEW MODE FLASHCARDS QUEUE (SM-2 SPACED REPETITION)
========================================================= */

const SRS_STORAGE_PREFIX = "linguapath_srs_v1_";
const SRS_DAILY_NEW_LIMIT = 20;
const SRS_DEFAULT_EASE = 2.5;
const SRS_MIN_EASE = 1.3;
const SRS_MAX_EASE = 3.0;
const SRS_DAY_MS = 24 * 60 * 60 * 1000;
const SRS_AGAIN_REQUEUE_OFFSET = 3;

let reviewQueue = [];
let currentReviewIndex = 0;
let reviewSessionState = createEmptyReviewSessionState([]);
let isReviewFlipped = false;
let reviewModeInitialized = false;
let reviewQueueMode = "due"; // "due" | "all"
let reviewAllDeckCards = [];
let srsCloudSyncTimer = null;
let lastSyncedSrsUid = "";

function getLocalDateKey(nowMs = Date.now()) {
  const d = new Date(nowMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function createEmptySrsStore() {
  return {
    version: 1,
    updatedAt: 0,
    dailyNewDate: "",
    dailyNewCount: 0,
    cards: {}
  };
}

function sanitizeSrsCardState(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const reps = Math.max(0, Math.min(10000, Math.round(Number(raw.reps) || 0)));
  const intervalDays = Math.max(0, Math.min(3650, Math.round(Number(raw.intervalDays) || 0)));
  const rawEase = Number(raw.ease);
  const ease = Number.isFinite(rawEase)
    ? Math.max(SRS_MIN_EASE, Math.min(SRS_MAX_EASE, Math.round(rawEase * 100) / 100))
    : SRS_DEFAULT_EASE;
  const lapses = Math.max(0, Math.min(10000, Math.round(Number(raw.lapses) || 0)));
  const dueAt = Math.max(0, Math.round(Number(raw.dueAt) || 0));
  const updatedAt = Math.max(0, Math.round(Number(raw.updatedAt) || 0));
  const out = { reps, intervalDays, ease, lapses, dueAt, updatedAt };
  const lr = Number(raw.lastRating);
  if (lr >= 1 && lr <= 4) out.lastRating = Math.round(lr);
  return out;
}

function parseSrsStore(raw) {
  let obj = null;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return createEmptySrsStore();
    try { obj = JSON.parse(trimmed); } catch { return createEmptySrsStore(); }
  } else if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    obj = raw;
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return createEmptySrsStore();
  const dateRaw = String(obj.dailyNewDate || "").trim();
  const dailyNewDate = /^\d{4}-\d{2}-\d{2}$/.test(dateRaw) ? dateRaw : "";
  const dailyNewCount = Math.max(0, Math.min(500, Math.round(Number(obj.dailyNewCount) || 0)));
  const updatedAt = Math.max(0, Math.round(Number(obj.updatedAt) || 0));
  const cards = {};
  if (obj.cards && typeof obj.cards === "object" && !Array.isArray(obj.cards)) {
    Object.entries(obj.cards).forEach(([id, entry]) => {
      const cleanId = String(id || "").trim().slice(0, 128);
      if (!cleanId) return;
      const clean = sanitizeSrsCardState(entry);
      if (clean) cards[cleanId] = clean;
    });
  }
  return { version: 1, updatedAt, dailyNewDate, dailyNewCount, cards };
}

function mergeSrsStores(aRaw, bRaw) {
  const a = parseSrsStore(aRaw);
  const b = parseSrsStore(bRaw);
  const cards = {};
  const allIds = new Set([...Object.keys(a.cards), ...Object.keys(b.cards)]);
  allIds.forEach((id) => {
    const ca = a.cards[id];
    const cb = b.cards[id];
    if (ca && !cb) cards[id] = ca;
    else if (!ca && cb) cards[id] = cb;
    else if (ca && cb) cards[id] = (cb.updatedAt || 0) >= (ca.updatedAt || 0) ? cb : ca;
  });
  let dailyNewDate = "";
  let dailyNewCount = 0;
  if (a.dailyNewDate > b.dailyNewDate) {
    dailyNewDate = a.dailyNewDate;
    dailyNewCount = a.dailyNewCount;
  } else if (b.dailyNewDate > a.dailyNewDate) {
    dailyNewDate = b.dailyNewDate;
    dailyNewCount = b.dailyNewCount;
  } else {
    dailyNewDate = a.dailyNewDate || b.dailyNewDate;
    dailyNewCount = Math.max(a.dailyNewCount, b.dailyNewCount);
  }
  return {
    version: 1,
    updatedAt: Math.max(a.updatedAt || 0, b.updatedAt || 0),
    dailyNewDate,
    dailyNewCount,
    cards
  };
}

function getActiveSrsUid() {
  try {
    const st = window.LinguaAuth && typeof window.LinguaAuth.getState === "function"
      ? window.LinguaAuth.getState()
      : null;
    const uid = String(st?.profile?.uid || st?.user?.uid || "").trim();
    return uid || "guest";
  } catch {
    return "guest";
  }
}

function loadLocalSrsStore(uid = getActiveSrsUid()) {
  try {
    const raw = localStorage.getItem(`${SRS_STORAGE_PREFIX}${uid || "guest"}`);
    return parseSrsStore(raw);
  } catch {
    return createEmptySrsStore();
  }
}

function saveLocalSrsStore(store, uid = getActiveSrsUid()) {
  try {
    localStorage.setItem(`${SRS_STORAGE_PREFIX}${uid || "guest"}`, JSON.stringify(parseSrsStore(store)));
  } catch {
    // ignore quota errors
  }
}

function getActiveSrsStore() {
  const uid = getActiveSrsUid();
  let merged = loadLocalSrsStore(uid);
  if (uid !== "guest" && window.LinguaAuth && typeof window.LinguaAuth.getLearningState === "function") {
    try {
      const ls = window.LinguaAuth.getLearningState();
      if (ls && ls.srsJson && ls.srsJson !== "{}") {
        merged = mergeSrsStores(merged, ls.srsJson);
      }
    } catch {
      // ignore read errors
    }
  }
  return merged;
}

function scheduleSrsCloudSync(store) {
  const uid = getActiveSrsUid();
  if (uid === "guest") return;
  if (!window.LinguaAuth || typeof window.LinguaAuth.saveLearningState !== "function") return;
  const serialized = JSON.stringify(parseSrsStore(store));
  if (srsCloudSyncTimer) clearTimeout(srsCloudSyncTimer);
  srsCloudSyncTimer = setTimeout(() => {
    srsCloudSyncTimer = null;
    try {
      window.LinguaAuth.saveLearningState({ srsJson: serialized }, { silent: true });
    } catch {
      // ignore background sync errors
    }
  }, 700);
}

function syncSrsOnAuthChange() {
  const uid = getActiveSrsUid();
  if (uid === "guest") {
    lastSyncedSrsUid = "";
    return;
  }
  const guestStore = loadLocalSrsStore("guest");
  const guestHasData = Object.keys(guestStore.cards).length > 0 || guestStore.dailyNewCount > 0;
  const activeStore = getActiveSrsStore();
  if (guestHasData) {
    const merged = mergeSrsStores(activeStore, guestStore);
    merged.updatedAt = Math.max(merged.updatedAt || 0, Date.now());
    saveLocalSrsStore(merged, uid);
    try {
      localStorage.removeItem(`${SRS_STORAGE_PREFIX}guest`);
    } catch {
      // ignore
    }
    scheduleSrsCloudSync(merged);
  } else if (uid !== lastSyncedSrsUid) {
    saveLocalSrsStore(activeStore, uid);
  }
  lastSyncedSrsUid = uid;

  const modal = document.getElementById("reviewModal");
  if (modal && modal.classList.contains("active")) {
    refreshReviewHeaderCounters();
    renderSrsIntervalPreviews(reviewQueue[currentReviewIndex]);
  }
}

function clampSrsEase(val) {
  return Math.max(SRS_MIN_EASE, Math.min(SRS_MAX_EASE, Math.round(val * 100) / 100));
}

function computeNextSrsState(prevRaw, rating, nowMs = Date.now()) {
  const prev = sanitizeSrsCardState(prevRaw) || {
    reps: 0,
    intervalDays: 0,
    ease: SRS_DEFAULT_EASE,
    lapses: 0,
    dueAt: 0,
    updatedAt: 0
  };
  const r = Math.max(1, Math.min(4, Math.round(Number(rating) || 3)));
  let reps = prev.reps;
  let intervalDays = prev.intervalDays;
  let ease = prev.ease || SRS_DEFAULT_EASE;
  let lapses = prev.lapses;
  let dueAt = nowMs;

  if (r === 1) {
    // Again: reset streak, record lapse, show again within ~10 minutes.
    reps = 0;
    intervalDays = 0;
    lapses += 1;
    ease = clampSrsEase(ease - 0.2);
    dueAt = nowMs + 10 * 60 * 1000;
  } else if (r === 2) {
    // Hard: advance conservatively and nudge ease down slightly.
    intervalDays = prev.reps === 0
      ? 1
      : Math.max(prev.intervalDays + 1, Math.round(prev.intervalDays * 1.2));
    reps = Math.max(1, prev.reps + 1);
    ease = clampSrsEase(ease - 0.15);
    dueAt = nowMs + intervalDays * SRS_DAY_MS;
  } else if (r === 3) {
    // Good: classic SM-2 graduating progression (1d -> 6d -> interval * ease).
    if (prev.reps === 0) intervalDays = 1;
    else if (prev.reps === 1) intervalDays = 6;
    else intervalDays = Math.max(prev.intervalDays + 1, Math.round(prev.intervalDays * ease));
    reps = prev.reps + 1;
    ease = clampSrsEase(ease);
    dueAt = nowMs + intervalDays * SRS_DAY_MS;
  } else {
    // Easy: longer jump and gentle ease boost.
    if (prev.reps === 0) intervalDays = 4;
    else if (prev.reps === 1) intervalDays = Math.max(7, Math.round(6 * 1.3));
    else intervalDays = Math.max(prev.intervalDays + 2, Math.round(prev.intervalDays * ease * 1.3));
    reps = prev.reps + 1;
    ease = clampSrsEase(ease + 0.15);
    dueAt = nowMs + intervalDays * SRS_DAY_MS;
  }

  return {
    reps,
    intervalDays,
    ease,
    lapses,
    dueAt,
    updatedAt: nowMs,
    lastRating: r
  };
}

function formatSrsIntervalLabel(state) {
  const days = Number(state && state.intervalDays) || 0;
  if (days <= 0) return "<10m";
  if (days < 30) return `${days}d`;
  if (days < 365) {
    const months = Math.round((days / 30) * 10) / 10;
    return `${Number.isInteger(months) ? months : months.toFixed(1)}mo`;
  }
  const years = Math.round((days / 365) * 10) / 10;
  return `${Number.isInteger(years) ? years : years.toFixed(1)}y`;
}

function buildSrsReviewQueue(allCards, store, mode = "due", nowMs = Date.now()) {
  const safeCards = Array.isArray(allCards) ? allCards : [];
  const safeStore = parseSrsStore(store);
  const todayKey = getLocalDateKey(nowMs);
  const dailyNewUsed = safeStore.dailyNewDate === todayKey ? safeStore.dailyNewCount : 0;
  const dailyNewRemaining = Math.max(0, SRS_DAILY_NEW_LIMIT - dailyNewUsed);

  const dueCards = [];
  const newCards = [];
  let learnedCount = 0;

  safeCards.forEach((card) => {
    const cid = String(card && card.id || "");
    const rec = cid ? safeStore.cards[cid] : null;
    if (!rec) {
      newCards.push(card);
      return;
    }
    if (rec.reps >= 1 && rec.intervalDays >= 1) {
      learnedCount++;
    }
    if ((rec.dueAt || 0) <= nowMs) {
      dueCards.push({ card, dueAt: rec.dueAt || 0 });
    }
  });

  dueCards.sort((a, b) => a.dueAt - b.dueAt);
  const orderedDue = dueCards.map((d) => d.card);
  const cappedNew = newCards.slice(0, dailyNewRemaining);

  const queue = mode === "all"
    ? shuffleCardsArray(safeCards)
    : [...orderedDue, ...cappedNew];

  return {
    queue,
    dueCount: orderedDue.length,
    newAvailableCount: newCards.length,
    dailyNewUsed,
    dailyNewRemaining,
    learnedCount
  };
}

function createEmptyReviewSessionState(cards = []) {
  const deckUniqueCardIds = new Set();
  (cards || []).forEach((c) => {
    if (c && c.id) deckUniqueCardIds.add(String(c.id));
  });
  return {
    deckUniqueCardIds,
    practicedCardIds: new Set(),
    masteredCardIds: new Set(),
    firstTryMasteredIds: new Set(),
    againCount: 0,
    attemptsByCardId: {}
  };
}

function computeReviewSummaryStats(sessionState = reviewSessionState) {
  const st = sessionState || createEmptyReviewSessionState([]);
  const deckCount = st.deckUniqueCardIds ? st.deckUniqueCardIds.size : 0;
  const practicedCount = st.practicedCardIds ? st.practicedCardIds.size : 0;
  const masteredCount = st.masteredCardIds ? st.masteredCardIds.size : 0;
  const firstTryCount = st.firstTryMasteredIds ? st.firstTryMasteredIds.size : 0;
  const againCount = Math.max(0, Number(st.againCount) || 0);
  const accuracy = practicedCount > 0 ? Math.round((firstTryCount / practicedCount) * 100) : 0;
  return { deckCount, practicedCount, masteredCount, firstTryCount, againCount, accuracy };
}

function setReviewModalView(view) {
  const emptyState = document.getElementById("reviewEmptyState");
  const caughtUpState = document.getElementById("reviewCaughtUpState");
  const cardArea = document.getElementById("reviewCardArea");
  const summaryScreen = document.getElementById("reviewSummaryScreen");

  const panels = {
    empty: emptyState,
    caughtUp: caughtUpState,
    cards: cardArea,
    summary: summaryScreen
  };

  Object.entries(panels).forEach(([key, el]) => {
    if (!el) return;
    const isActive = key === view;
    el.hidden = !isActive;
    el.style.display = isActive ? "block" : "none";
  });
}

function refreshReviewHeaderCounters(nowMs = Date.now()) {
  const store = getActiveSrsStore();
  const srsMeta = buildSrsReviewQueue(reviewAllDeckCards, store, reviewQueueMode, nowMs);
  const dueQueueSize = srsMeta.dueCount + Math.min(srsMeta.newAvailableCount, srsMeta.dailyNewRemaining);

  const dueBtn = document.getElementById("reviewModeDueBtn");
  const allBtn = document.getElementById("reviewModeAllBtn");
  if (dueBtn) {
    const isDue = reviewQueueMode === "due";
    dueBtn.classList.toggle("is-active", isDue);
    dueBtn.setAttribute("aria-selected", isDue ? "true" : "false");
  }
  if (allBtn) {
    const isAll = reviewQueueMode === "all";
    allBtn.classList.toggle("is-active", isAll);
    allBtn.setAttribute("aria-selected", isAll ? "true" : "false");
  }

  const dueModeCountEl = document.getElementById("reviewModeDueCount");
  const allModeCountEl = document.getElementById("reviewModeAllCount");
  const dueCountEl = document.getElementById("reviewDueCount");
  const newLeftEl = document.getElementById("reviewNewLeftCount");
  const masteredEl = document.getElementById("reviewMasteredCount");
  const practiceEl = document.getElementById("reviewPracticeCount");

  if (dueModeCountEl) dueModeCountEl.textContent = String(dueQueueSize);
  if (allModeCountEl) allModeCountEl.textContent = String(reviewAllDeckCards.length);
  if (dueCountEl) dueCountEl.textContent = String(srsMeta.dueCount);
  if (newLeftEl) {
    const newLeftNow = Math.min(srsMeta.newAvailableCount, srsMeta.dailyNewRemaining);
    newLeftEl.textContent = `${newLeftNow}/${SRS_DAILY_NEW_LIMIT}`;
  }
  if (masteredEl) masteredEl.textContent = String(srsMeta.learnedCount);
  if (practiceEl) practiceEl.textContent = String(Math.max(0, reviewQueue.length - currentReviewIndex));
  return srsMeta;
}

function renderSrsIntervalPreviews(card, nowMs = Date.now()) {
  const store = getActiveSrsStore();
  const prev = card && card.id ? store.cards[String(card.id)] : null;
  const targets = [
    { id: "srsPreviewAgain", rating: 1 },
    { id: "srsPreviewHard", rating: 2 },
    { id: "srsPreviewGood", rating: 3 },
    { id: "srsPreviewEasy", rating: 4 }
  ];
  targets.forEach(({ id, rating }) => {
    const el = document.getElementById(id);
    if (!el) return;
    const nextState = computeNextSrsState(prev, rating, nowMs);
    el.textContent = formatSrsIntervalLabel(nextState);
  });
}

function setupReviewMode() {
  if (reviewModeInitialized) {
    return;
  }
  reviewModeInitialized = true;

  const startBtn = document.getElementById("startReviewModeBtn");
  if (startBtn) {
    startBtn.addEventListener("click", (e) => {
      e.preventDefault();
      startReviewMode();
    });
  }

  const closeBtn = document.getElementById("closeReviewModalBtn");
  if (closeBtn) {
    closeBtn.addEventListener("click", closeReviewModal);
  }

  const emptyCloseBtn = document.getElementById("closeReviewEmptyBtn");
  if (emptyCloseBtn) {
    emptyCloseBtn.addEventListener("click", () => {
      closeReviewModal();
      const lessonsSec = document.getElementById("lessons");
      if (lessonsSec) {
        lessonsSec.scrollIntoView({ behavior: "smooth" });
      }
    });
  }

  const caughtUpCloseBtn = document.getElementById("closeReviewCaughtUpBtn");
  if (caughtUpCloseBtn) {
    caughtUpCloseBtn.addEventListener("click", closeReviewModal);
  }

  const caughtUpAllBtn = document.getElementById("reviewPracticeAllBtn");
  if (caughtUpAllBtn) {
    caughtUpAllBtn.addEventListener("click", () => {
      startReviewMode("all");
    });
  }

  const summaryCloseBtn = document.getElementById("summaryCloseBtn");
  if (summaryCloseBtn) {
    summaryCloseBtn.addEventListener("click", closeReviewModal);
  }

  const summaryAllBtn = document.getElementById("summaryPracticeAllBtn");
  if (summaryAllBtn) {
    summaryAllBtn.addEventListener("click", () => {
      startReviewMode("all");
    });
  }

  const reshuffleBtn = document.getElementById("reshuffleQueueBtn");
  if (reshuffleBtn) {
    reshuffleBtn.addEventListener("click", handleReshuffleReviewQueue);
  }

  const restartBtn = document.getElementById("summaryRestartShuffledBtn");
  if (restartBtn) {
    restartBtn.addEventListener("click", () => {
      startReviewMode(reviewQueueMode);
    });
  }

  // Due Today | All Cards mode toggle
  const dueModeBtn = document.getElementById("reviewModeDueBtn");
  if (dueModeBtn) {
    dueModeBtn.addEventListener("click", () => {
      if (reviewQueueMode !== "due") {
        startReviewMode("due");
      }
    });
  }

  const allModeBtn = document.getElementById("reviewModeAllBtn");
  if (allModeBtn) {
    allModeBtn.addEventListener("click", () => {
      if (reviewQueueMode !== "all") {
        startReviewMode("all");
      }
    });
  }

  // Flip card controls
  const flipBtn = document.getElementById("reviewFlipCardBtn");
  if (flipBtn) {
    flipBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleFlashcardFlip();
    });
  }

  let suppressNextFlashcardClick = false;
  const flashcardContainer = document.getElementById("flashcardContainer");
  if (flashcardContainer) {
    flashcardContainer.addEventListener("click", (e) => {
      if (suppressNextFlashcardClick) {
        suppressNextFlashcardClick = false;
        return;
      }
      if (e.target.closest("button") || e.target.closest(".card-audio-btn")) {
        return;
      }
      toggleFlashcardFlip();
    });

    // Mobile & touch swipe-to-rate gestures (Swipe Left = Again, Swipe Right = Good)
    let touchStartX = 0;
    let touchStartY = 0;
    let touchDeltaX = 0;
    let swipeLockedAxis = null; // null | 'x' | 'y'
    let swipeActive = false;

    const resetSwipeVisuals = () => {
      flashcardContainer.classList.remove("is-swiping", "is-swiping-left", "is-swiping-right");
      flashcardContainer.style.transform = "";
    };

    flashcardContainer.addEventListener("touchstart", (e) => {
      if (!e.touches || e.touches.length !== 1) return;
      if (e.target && (e.target.closest("button") || e.target.closest(".card-audio-btn"))) return;
      touchStartX = e.touches[0].clientX;
      touchStartY = e.touches[0].clientY;
      touchDeltaX = 0;
      swipeLockedAxis = null;
      swipeActive = true;
    }, { passive: true });

    flashcardContainer.addEventListener("touchmove", (e) => {
      if (!swipeActive || !e.touches || e.touches.length !== 1) return;
      const dx = e.touches[0].clientX - touchStartX;
      const dy = e.touches[0].clientY - touchStartY;

      if (!swipeLockedAxis) {
        if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
        swipeLockedAxis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
      }
      if (swipeLockedAxis !== "x") return;

      touchDeltaX = dx;
      const clamped = Math.max(-140, Math.min(140, dx));
      const tilt = (clamped / 140) * 6;
      flashcardContainer.classList.add("is-swiping");
      flashcardContainer.classList.toggle("is-swiping-right", clamped > 24);
      flashcardContainer.classList.toggle("is-swiping-left", clamped < -24);
      flashcardContainer.style.transform = `translateX(${clamped}px) rotate(${tilt.toFixed(2)}deg)`;
    }, { passive: true });

    const finishSwipe = () => {
      if (!swipeActive) return;
      const finalDx = touchDeltaX;
      const wasHorizontal = swipeLockedAxis === "x";
      swipeActive = false;
      swipeLockedAxis = null;
      touchDeltaX = 0;
      resetSwipeVisuals();

      if (wasHorizontal && Math.abs(finalDx) >= 18) {
        suppressNextFlashcardClick = true;
        setTimeout(() => { suppressNextFlashcardClick = false; }, 220);
      }

      if (wasHorizontal && finalDx >= 72) {
        handleReviewRate(3);
      } else if (wasHorizontal && finalDx <= -72) {
        handleReviewRate(1);
      }
    };

    flashcardContainer.addEventListener("touchend", finishSwipe, { passive: true });
    flashcardContainer.addEventListener("touchcancel", () => {
      swipeActive = false;
      swipeLockedAxis = null;
      touchDeltaX = 0;
      resetSwipeVisuals();
    }, { passive: true });
  }

  // SM-2 rating buttons
  [
    { id: "reviewRateAgainBtn", rating: 1 },
    { id: "reviewRateHardBtn", rating: 2 },
    { id: "reviewRateGoodBtn", rating: 3 },
    { id: "reviewRateEasyBtn", rating: 4 }
  ].forEach(({ id, rating }) => {
    const btn = document.getElementById(id);
    if (btn) {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        handleReviewRate(rating);
      });
    }
  });

  // Pronounce action button in utility row
  const deckPronounceBtn = document.getElementById("reviewPronounceBtn");
  if (deckPronounceBtn) {
    deckPronounceBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      playCurrentReviewAudio(deckPronounceBtn);
    });
  }

  const frontAudioBtn = document.getElementById("cardFrontAudioBtn");
  if (frontAudioBtn) {
    frontAudioBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      playCurrentReviewAudio(frontAudioBtn);
    });
  }

  const frontStrokeBtn = document.getElementById("cardFrontStrokeBtn");
  if (frontStrokeBtn) {
    frontStrokeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      playFlashcardStrokeAnimation();
    });
  }

  const backAudioBtn = document.getElementById("cardBackAudioBtn");
  if (backAudioBtn) {
    backAudioBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      playCurrentReviewAudio(backAudioBtn);
    });
  }

  const modal = document.getElementById("reviewModal");
  if (modal) {
    modal.addEventListener("click", (e) => {
      if (e.target === modal) {
        closeReviewModal();
      }
    });
  }

  document.addEventListener("keydown", handleReviewKeyboardShortcuts);
}

function startReviewMode(requestedMode) {
  const modal = document.getElementById("reviewModal");
  if (!modal) return;

  modal.classList.add("active");
  modal.setAttribute("aria-hidden", "false");
  document.body.style.overflow = "hidden";

  if (requestedMode === "due" || requestedMode === "all") {
    reviewQueueMode = requestedMode;
  } else {
    reviewQueueMode = "due";
  }

  const visiblePool = (lessonData || []).filter(isHomeLessonVisibleToStudents);
  const allLessonIds = visiblePool.map((l, i) => l.id || l.lessonId || `lesson-0${i + 1}`);
  reviewAllDeckCards = getReviewCardsForLessons(allLessonIds);

  const store = getActiveSrsStore();
  const srsResult = buildSrsReviewQueue(reviewAllDeckCards, store, reviewQueueMode, Date.now());
  reviewQueue = srsResult.queue;
  reviewSessionState = createEmptyReviewSessionState(reviewQueue);
  currentReviewIndex = 0;

  refreshReviewHeaderCounters();

  if (reviewAllDeckCards.length === 0) {
    setReviewModalView("empty");
    const fill = document.getElementById("reviewProgressFill");
    if (fill) fill.style.width = "0%";
    const counter = document.getElementById("reviewCardCounter");
    if (counter) counter.textContent = "0 cards available";
    return;
  }

  if (reviewQueue.length === 0 && reviewQueueMode === "due") {
    setReviewModalView("caughtUp");
    const fill = document.getElementById("reviewProgressFill");
    if (fill) fill.style.width = "100%";
    const counter = document.getElementById("reviewCardCounter");
    if (counter) counter.textContent = "0 due right now";
    const sub = document.getElementById("reviewCaughtUpSubtitle");
    if (sub) {
      if (srsResult.dailyNewRemaining === 0 && srsResult.newAvailableCount > 0) {
        sub.textContent = `You completed all due reviews and reached today's ${SRS_DAILY_NEW_LIMIT}-card new vocabulary limit. Switch to All Cards to keep practicing anytime.`;
      } else {
        sub.textContent = "Every card is scheduled for a future review date. Great retention work — or practice all cards anytime.";
      }
    }
    return;
  }

  setReviewModalView("cards");
  renderCurrentReviewCard();
}

function closeReviewModal() {
  const modal = document.getElementById("reviewModal");
  if (modal) {
    modal.classList.remove("active");
    modal.setAttribute("aria-hidden", "true");
  }
  document.body.style.overflow = "";
  stopAllAudio();

  if (window.location.hash === "#review") {
    if (window.history && window.history.pushState) {
      window.history.pushState(null, "", window.location.pathname + window.location.search);
    } else {
      window.location.hash = "";
    }
  }
}

function getReviewCardsForLessons(lessonIds) {
  const norm = (s) => String(s || "").trim().toLowerCase().replace(/[^a-z0-9]/g, "");
  const targetNorms = (lessonIds || []).map(norm);
  const cards = [];

  // Match lessons
  (lessonData || []).forEach((row, index) => {
    const rawId = row.id || row.lessonId || `lesson-0${index + 1}`;
    const rNorm = norm(rawId);
    const isTarget = targetNorms.includes(rNorm) ||
      targetNorms.some(t => t && (rNorm.includes(t) || t.includes(rNorm)));

    if (!isTarget) return;

    const lessonTitle = row.title || row.chineseTitle || rawId;

    // 1. Gather vocabulary rows for this lesson
    const matchingVocab = (vocabularyData || []).filter((v) => {
      const vLesson = norm(v.lessonId || v.lesson_id || v.id);
      return vLesson === rNorm || vLesson.includes(rNorm) || rNorm.includes(vLesson);
    });

    if (matchingVocab.length > 0) {
      matchingVocab.forEach((v, vIndex) => {
        const char = v.character || v.chinese || "";
        // Find matching story sentence for context
        const matchingStory = (storyData || []).find((s) => {
          const sLesson = norm(s.lessonId || s.lesson_id || s.id);
          const sameLesson = sLesson === rNorm || sLesson.includes(rNorm) || rNorm.includes(sLesson);
          const sText = String(s.chinese || s.character || "");
          return sameLesson && sText.includes(char);
        });

        cards.push({
          id: `${rawId}-vocab-${v.order || vIndex + 1}`,
          lessonId: rawId,
          source: `${lessonTitle} • Vocabulary`,
          character: char,
          pinyin: v.pinyin || "",
          meaning: v.meaning || v.english || "",
          audio: v.audio || "",
          contextChinese: matchingStory ? matchingStory.chinese : "",
          contextEnglish: matchingStory ? matchingStory.english : ""
        });
      });
    } else {
      // Create flashcard from core lesson info
      cards.push({
        id: `${rawId}-core`,
        lessonId: rawId,
        source: `${lessonTitle} • Core Lesson`,
        character: row.chineseTitle || row.title || "",
        pinyin: row.pinyin || "",
        meaning: row.meaning || row.description || row.title || "",
        audio: row.audio || "",
        contextChinese: row.chineseTitle ? `${row.chineseTitle} - ${row.title || ""}` : "",
        contextEnglish: row.description || ""
      });
    }
  });

  return cards;
}

function shuffleCardsArray(array) {
  const copy = [...array];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function renderCurrentReviewCard() {
  if (currentReviewIndex >= reviewQueue.length) {
    showReviewSummary();
    return;
  }

  const card = reviewQueue[currentReviewIndex];
  isReviewFlipped = false;

  const inner = document.getElementById("flashcardInner");
  if (inner) {
    inner.classList.remove("is-flipped");
  }

  // Front card
  const frontTag = document.getElementById("cardSourceTag");
  const frontChar = document.getElementById("cardFrontChar");
  const frontWriterBox = document.getElementById("cardFrontWriterContainer");
  const strokeBtn = document.getElementById("cardFrontStrokeBtn");

  if (frontTag) frontTag.textContent = card.source;
  if (frontChar) {
    frontChar.textContent = card.character;
    frontChar.style.display = "";
  }
  if (frontWriterBox) {
    frontWriterBox.style.display = "none";
    frontWriterBox.innerHTML = "";
  }
  if (strokeBtn) {
    strokeBtn.textContent = "✍️ Stroke Order";
    strokeBtn.disabled = false;
  }
  activeFlashcardWriter = null;

  // Back card
  const backTag = document.getElementById("cardBackSourceTag");
  const backChar = document.getElementById("cardBackChar");
  const backPinyin = document.getElementById("cardBackPinyin");
  const backMeaning = document.getElementById("cardBackMeaning");
  const contextBox = document.getElementById("cardBackContext");
  const contextZh = document.getElementById("cardContextChinese");
  const contextEn = document.getElementById("cardContextEnglish");

  if (backTag) backTag.textContent = card.source;
  if (backChar) backChar.textContent = card.character;
  if (backPinyin) backPinyin.textContent = card.pinyin;
  if (backMeaning) backMeaning.textContent = card.meaning;

  if (card.contextChinese) {
    if (contextBox) contextBox.style.display = "inline-flex";
    if (contextZh) contextZh.textContent = card.contextChinese;
    if (contextEn) contextEn.textContent = card.contextEnglish;
  } else {
    if (contextBox) contextBox.style.display = "none";
  }

  // Reset audio button states
  const frontAudioBtn = document.getElementById("cardFrontAudioBtn");
  const backAudioBtn = document.getElementById("cardBackAudioBtn");
  const deckPronounceBtn = document.getElementById("reviewPronounceBtn");
  [frontAudioBtn, backAudioBtn].forEach((btn) => {
    if (btn) {
      btn.textContent = "🔊 Pronounce";
      btn.classList.remove("playing", "is-loading");
    }
  });
  if (deckPronounceBtn) {
    deckPronounceBtn.classList.remove("playing", "is-loading");
    const lbl = deckPronounceBtn.querySelector("strong");
    if (lbl) lbl.textContent = "Pronounce";
  }

  // Progress Bar, SRS Counters & Live Interval Previews
  const fill = document.getElementById("reviewProgressFill");
  const counter = document.getElementById("reviewCardCounter");

  const stats = computeReviewSummaryStats();
  const progressPercent = stats.deckCount > 0
    ? Math.min(100, Math.round((stats.masteredCount / stats.deckCount) * 100))
    : 0;

  if (fill) fill.style.width = `${progressPercent}%`;
  if (counter) counter.textContent = `Card ${currentReviewIndex + 1} of ${reviewQueue.length}`;

  refreshReviewHeaderCounters();
  renderSrsIntervalPreviews(card);

  const container = document.getElementById("flashcardContainer");
  if (container) {
    container.focus();
  }
}

function toggleFlashcardFlip() {
  const inner = document.getElementById("flashcardInner");
  if (!inner) return;
  isReviewFlipped = !isReviewFlipped;
  inner.classList.toggle("is-flipped", isReviewFlipped);
}

function handleReviewRate(rating) {
  const card = reviewQueue[currentReviewIndex];
  if (!card) return;

  const r = Math.max(1, Math.min(4, Math.round(Number(rating) || 3)));
  const cid = String(card.id || "");
  const nowMs = Date.now();
  const todayKey = getLocalDateKey(nowMs);

  // Persist SM-2 progress locally first, then schedule debounced cloud sync.
  if (cid) {
    const store = getActiveSrsStore();
    const prevRecord = store.cards[cid] || null;
    const wasNewCard = !prevRecord;
    const nextRecord = computeNextSrsState(prevRecord, r, nowMs);
    store.cards[cid] = nextRecord;
    store.updatedAt = nowMs;
    if (store.dailyNewDate !== todayKey) {
      store.dailyNewDate = todayKey;
      store.dailyNewCount = 0;
    }
    if (wasNewCard) {
      store.dailyNewCount += 1;
    }
    saveLocalSrsStore(store);
    scheduleSrsCloudSync(store);

    const priorAttempts = reviewSessionState.attemptsByCardId[cid] || 0;
    reviewSessionState.practicedCardIds.add(cid);
    if (r === 1) {
      reviewSessionState.againCount = (reviewSessionState.againCount || 0) + 1;
      reviewSessionState.attemptsByCardId[cid] = priorAttempts + 1;
      // Re-queue missed card a few slots ahead for active recall within the same session.
      const insertAt = Math.min(reviewQueue.length, currentReviewIndex + 1 + SRS_AGAIN_REQUEUE_OFFSET);
      reviewQueue.splice(insertAt, 0, card);
    } else {
      reviewSessionState.masteredCardIds.add(cid);
      if (r >= 3 && priorAttempts === 0) {
        reviewSessionState.firstTryMasteredIds.add(cid);
      }
    }
  }

  playFeedbackSound(r !== 1);
  currentReviewIndex++;
  renderCurrentReviewCard();
}

function handleReviewGotIt() {
  handleReviewRate(3);
}

function handleReviewNeedPractice() {
  handleReviewRate(1);
}

function handleReshuffleReviewQueue() {
  if (currentReviewIndex >= reviewQueue.length) return;

  const currentAndRemaining = reviewQueue.slice(currentReviewIndex);
  const shuffled = shuffleCardsArray(currentAndRemaining);
  reviewQueue = [...reviewQueue.slice(0, currentReviewIndex), ...shuffled];

  renderCurrentReviewCard();

  const reshuffleBtn = document.getElementById("reshuffleQueueBtn");
  if (reshuffleBtn) {
    const originalText = reshuffleBtn.innerHTML;
    reshuffleBtn.innerHTML = "✨ Shuffled!";
    setTimeout(() => {
      reshuffleBtn.innerHTML = originalText;
    }, 1200);
  }
}

function playCurrentReviewAudio(button) {
  const card = reviewQueue[currentReviewIndex];
  if (!card) return;

  const isDeckBtn = Boolean(button && button.id === "reviewPronounceBtn");
  const targetLabelEl = isDeckBtn ? button.querySelector("strong") : null;

  if (isDeckBtn && targetLabelEl) {
    if (window.LinguaAudio && typeof window.LinguaAudio.playFile === "function") {
      const resolvedUrl = hasAudio(card.audio) ? backendAssetUrl(card.audio) : "";
      button.classList.add("playing");
      targetLabelEl.textContent = resolvedUrl ? "Loading…" : "Playing…";
      window.LinguaAudio.playFile(
        resolvedUrl,
        card.character,
        () => {
          targetLabelEl.textContent = "Playing…";
        },
        () => {
          button.classList.remove("playing", "is-loading");
          targetLabelEl.textContent = "Pronounce";
        },
        { slowTimeoutMs: 4500 }
      );
      return;
    }
  }

  playExcelAudio(
    card.audio,
    button,
    "🔊 Pronounce",
    "🔊 Playing...",
    card.character
  );
}

function showReviewSummary() {
  const stats = computeReviewSummaryStats();
  const fill = document.getElementById("reviewProgressFill");
  const counter = document.getElementById("reviewCardCounter");

  if (reviewQueue.length === 0 || stats.practicedCount === 0) {
    setReviewModalView("empty");
    if (fill) fill.style.width = "0%";
    if (counter) counter.textContent = "0 cards available";
    return;
  }

  setReviewModalView("summary");

  const totalEl = document.getElementById("summaryTotalCards");
  const masteredEl = document.getElementById("summaryMasteredCards");
  const accuracyEl = document.getElementById("summaryAccuracy");

  if (fill) fill.style.width = "100%";
  if (counter) {
    counter.textContent = `Completed ${stats.masteredCount} of ${stats.deckCount || stats.practicedCount}`;
  }

  if (totalEl) totalEl.textContent = String(stats.practicedCount);
  if (masteredEl) masteredEl.textContent = String(stats.masteredCount);
  if (accuracyEl) accuracyEl.textContent = String(stats.againCount);
  refreshReviewHeaderCounters();

  // Celebratory sound
  playFeedbackSound(true);
}

function isEditableShortcutTarget(target) {
  if (!target) return false;
  const tag = String(target.tagName || "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  if (typeof target.closest === "function" && target.closest("input, textarea, select, [contenteditable='true'], [contenteditable='']")) {
    return true;
  }
  return false;
}

function hasBlockingModalOverReview() {
  const blockingSelectors = [
    ".lp-modal-backdrop.is-open",
    "#lpAuthBackdrop.is-open",
    "#reminderModal.active",
    "#reelModal.active",
    "#lessonReviewModal.active"
  ];
  for (const sel of blockingSelectors) {
    if (document.querySelector(sel)) return true;
  }
  const openDialogs = document.querySelectorAll('[role="dialog"][aria-hidden="false"]');
  for (const dlg of openDialogs) {
    if (dlg.id !== "reviewModal") return true;
  }
  return false;
}

function handleReviewKeyboardShortcuts(e) {
  const modal = document.getElementById("reviewModal");
  if (!modal || !modal.classList.contains("active")) {
    return;
  }

  // Ignore modifier combinations, IME composition, editable fields, or when another modal sits on top
  if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) {
    return;
  }
  if (isEditableShortcutTarget(e.target)) {
    return;
  }
  if (hasBlockingModalOverReview()) {
    return;
  }

  const cardArea = document.getElementById("reviewCardArea");
  const isCardAreaVisible = cardArea && !cardArea.hidden && cardArea.style.display !== "none";

  if (e.key === "Escape") {
    e.preventDefault();
    closeReviewModal();
    return;
  }

  if (!isCardAreaVisible) {
    return;
  }

  const focusedInteractiveControl =
    e.target &&
    typeof e.target.closest === "function" &&
    e.target.closest("button, a") &&
    e.target.id !== "flashcardContainer";

  if (e.code === "Space" || e.key === " ") {
    // Allow Space to activate a focused button normally without double-flipping the card
    if (focusedInteractiveControl) return;
    e.preventDefault();
    toggleFlashcardFlip();
  } else if (e.key === "1" || e.key === "ArrowLeft") {
    e.preventDefault();
    handleReviewRate(1);
  } else if (e.key === "2") {
    e.preventDefault();
    handleReviewRate(2);
  } else if (e.key === "3" || e.key === "ArrowRight") {
    e.preventDefault();
    handleReviewRate(3);
  } else if (e.key === "4") {
    e.preventDefault();
    handleReviewRate(4);
  } else if (e.key === "a" || e.key === "A") {
    e.preventDefault();
    const frontAudioBtn = document.getElementById("cardFrontAudioBtn");
    const backAudioBtn = document.getElementById("cardBackAudioBtn");
    const deckBtn = document.getElementById("reviewPronounceBtn");
    const targetAudioBtn = (isReviewFlipped ? backAudioBtn : frontAudioBtn) || deckBtn;
    playCurrentReviewAudio(targetAudioBtn);
  }
}

window.LinguaFlashcards = {
  isEditableShortcutTarget,
  hasBlockingModalOverReview,
  handleReviewKeyboardShortcuts,
  toggleFlashcardFlip,
  handleReviewRate,
  handleReviewGotIt,
  handleReviewNeedPractice,
  playCurrentReviewAudio,
  computeNextSrsState,
  formatSrsIntervalLabel,
  buildSrsReviewQueue,
  mergeSrsStores,
  getActiveSrsStore
};


/* =========================================================
   FEATURED REELS & VIDEO MODAL INTERACTIONS
========================================================= */

let reelModalBound = false;

function canonicalizeHomepageMediaPath(rawPath) {
  const clean = String(rawPath || "").trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (!clean) return "";
  if (/^\/?assets\/images\/(story2-(?:poster|0[1-5]))\.jpg$/i.test(clean)) {
    return clean.replace(/^\/+/, "").replace(/\.jpg$/i, ".svg");
  }
  return clean;
}

function setupReelsInteractions() {
  const reelCards = document.querySelectorAll(".reel-card");
  const modal = document.getElementById("reelModal");
  const modalVideo = document.getElementById("reelModalVideo");
  const modalTitle = document.getElementById("reelModalTitle");
  const modalDesc = document.getElementById("reelModalDesc");
  const modalStatus = document.getElementById("reelModalStatus");
  const closeBtn = document.getElementById("closeReelModalBtn");

  if (reelCards.length) {
    reelCards.forEach((card) => {
      if (card.dataset.reelBound === "1") return;
      card.dataset.reelBound = "1";
      const previewVideo = card.querySelector(".reel-preview-video");

      card.addEventListener("mouseenter", () => {
        if (previewVideo) {
          if (!previewVideo.getAttribute("src") && previewVideo.dataset.src) {
            previewVideo.src = previewVideo.dataset.src;
          }
          if (previewVideo.paused) {
            previewVideo.play().catch(() => {});
          }
        }
      });

      card.addEventListener("mouseleave", () => {
        if (previewVideo && !previewVideo.paused) {
          previewVideo.pause();
        }
      });

      card.addEventListener("click", () => {
        const rawVideoPath = card.dataset.rawVideo || card.dataset.video || (previewVideo && previewVideo.querySelector("source") ? previewVideo.querySelector("source").src : "");
        const rawPosterPath = card.dataset.rawPoster || card.dataset.poster || (previewVideo ? previewVideo.getAttribute("poster") || "" : "");
        const videoSrc = card.dataset.video || backendAssetUrl(rawVideoPath);
        const posterSrc = card.dataset.poster || backendAssetUrl(rawPosterPath);
        const title = card.dataset.title || "Chinese Reel Video";
        const desc = card.dataset.desc || "Bite-sized culture and Mandarin dialogue.";

        document.querySelectorAll(".reel-preview-video").forEach((pv) => {
          try {
            if (!pv.paused) pv.pause();
          } catch (_) {}
        });

        if (modal && modalVideo) {
          const modalWrap = modal.querySelector(".reel-modal-video-wrap");
          const existingEmbed = modalWrap ? modalWrap.querySelector("#reelModalEmbed") : null;
          if (existingEmbed) {
            existingEmbed.src = "about:blank";
            existingEmbed.remove();
          }

          if (modalStatus) {
            modalStatus.hidden = true;
            modalStatus.textContent = "";
          }
          modalVideo.onerror = null;
          modalVideo.onloadeddata = null;
          if (window.LinguaBackend && typeof window.LinguaBackend.resetMediaFallbackState === "function") {
            window.LinguaBackend.resetMediaFallbackState(modalVideo);
          }

          const parsedVid =
            window.LinguaBackend && typeof window.LinguaBackend.parseExternalVideoSource === "function"
              ? window.LinguaBackend.parseExternalVideoSource(rawVideoPath)
              : { isEmbed: false, isExternal: false, streamUrl: "", embedUrl: "", autoplayEmbedUrl: "", thumbnailUrl: "" };

          if (modalTitle) modalTitle.textContent = title;
          if (modalDesc) modalDesc.textContent = desc;
          const modalFsBtn = document.getElementById("homeReelModalFullscreenBtn");

          if (parsedVid && parsedVid.isEmbed && parsedVid.embedUrl && modalWrap) {
            modalVideo.pause();
            modalVideo.removeAttribute("src");
            modalVideo.load();
            modalVideo.hidden = true;
            modalVideo.style.display = "none";

            const iframe = document.createElement("iframe");
            iframe.id = "reelModalEmbed";
            iframe.className = "reel-modal-embed";
            iframe.src = parsedVid.autoplayEmbedUrl || parsedVid.embedUrl;
            iframe.title = title;
            iframe.setAttribute("allow", "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen");
            iframe.setAttribute("allowfullscreen", "");
            iframe.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
            iframe.setAttribute("data-fs-title", title);
            modalWrap.appendChild(iframe);

            if (modalFsBtn) {
              modalFsBtn.setAttribute("data-lp-video-target", "#reelModalEmbed");
              modalFsBtn.setAttribute("data-lp-video-title", title);
            }

            modal.classList.add("active");
            modal.setAttribute("aria-hidden", "false");
            document.body.style.overflow = "hidden";
          } else {
            modalVideo.hidden = false;
            modalVideo.style.display = "";

            const effectivePosterRaw = rawPosterPath || (parsedVid && parsedVid.thumbnailUrl) || "";
            if (effectivePosterRaw && window.LinguaBackend && typeof window.LinguaBackend.resolvePosterWithFallback === "function") {
              window.LinguaBackend.resolvePosterWithFallback(modalVideo, effectivePosterRaw, "assets/images/story-poster.jpg");
            } else if (posterSrc || (parsedVid && parsedVid.thumbnailUrl)) {
              modalVideo.poster = posterSrc || parsedVid.thumbnailUrl;
            } else {
              modalVideo.removeAttribute("poster");
            }

            const streamSrc = parsedVid && parsedVid.isExternal && parsedVid.streamUrl ? parsedVid.streamUrl : videoSrc;
            const homeReelResilience =
              window.LinguaAudio && typeof window.LinguaAudio.attachVideoResilience === "function" && modalWrap
                ? window.LinguaAudio.attachVideoResilience(modalVideo, modalWrap, {
                    showOnInitialLoad: true,
                    slowThresholdMs: 5000,
                    getRetrySrc: () => streamSrc,
                    getTtsText: () => String(card.dataset.cn || title || desc || "").trim(),
                    fallbackNote: "Title and caption stay readable below while video loads. Tap Retry or open the full Reels gallery for quad-language subtitles."
                  })
                : null;

            modalVideo.src = streamSrc;
            modalVideo._lpUserInitiatedPlay = true;
            if (homeReelResilience) homeReelResilience.setLoading();
            modalVideo.onloadeddata = () => {
              if (homeReelResilience) homeReelResilience.clear();
              if (modalStatus) {
                modalStatus.hidden = true;
                modalStatus.textContent = "";
              }
            };
            modalVideo.onerror = () => {
              if (window.LinguaBackend && typeof window.LinguaBackend.tryNextMediaFallback === "function") {
                if (window.LinguaBackend.tryNextMediaFallback(modalVideo, rawVideoPath)) {
                  modalVideo.play().catch(() => {});
                  return;
                }
              }
              if (homeReelResilience) {
                homeReelResilience.setError("This reel video could not load on your connection.");
              }
              if (modalStatus) {
                modalStatus.hidden = false;
                modalStatus.textContent = "Video unavailable right now — use Retry Video or Listen via Voice above.";
              }
            };

            if (modalFsBtn) {
              modalFsBtn.setAttribute("data-lp-video-target", "#reelModalVideo");
              modalFsBtn.setAttribute("data-lp-video-title", title);
            }

            modal.classList.add("active");
            modal.setAttribute("aria-hidden", "false");
            document.body.style.overflow = "hidden";
            modalVideo.currentTime = 0;
            modalVideo.play().catch(() => {});
          }
        }
      });
    });
  }

  if (reelModalBound) return;
  reelModalBound = true;

  function closeReelModal() {
    if (window.LinguaBackend && typeof window.LinguaBackend.closeVideoFullscreen === "function") {
      try { window.LinguaBackend.closeVideoFullscreen(); } catch (_) {}
    }
    if (!modal) return;
    const modalWrap = modal.querySelector(".reel-modal-video-wrap");
    const activeEmbed = modalWrap ? modalWrap.querySelector("#reelModalEmbed") : null;
    if (activeEmbed) {
      activeEmbed.src = "about:blank";
      activeEmbed.remove();
    }
    modal.classList.remove("active");
    modal.setAttribute("aria-hidden", "true");
    document.body.style.overflow = "";
    if (modalStatus) {
      modalStatus.hidden = true;
      modalStatus.textContent = "";
    }
    if (modalVideo) {
      if (modalVideo._lpResilienceController && typeof modalVideo._lpResilienceController.destroy === "function") {
        modalVideo._lpResilienceController.destroy();
      }
      modalVideo.onerror = null;
      modalVideo.onloadeddata = null;
      modalVideo.pause();
      modalVideo.removeAttribute("src");
      modalVideo.load();
      modalVideo.hidden = false;
      modalVideo.style.display = "";
    }
  }

  if (closeBtn) {
    closeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      closeReelModal();
    });
  }

  if (modal) {
    modal.addEventListener("click", (e) => {
      if (e.target === modal) {
        closeReelModal();
      }
    });
  }

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && modal && modal.classList.contains("active")) {
      closeReelModal();
    }
  });
}


/* =========================================================
   HOMEPAGE CMS HYDRATION & FEATURED ITEMS RENDERER
========================================================= */

let cachedHomeReels = (typeof window !== "undefined" && window.__INITIAL_REELS_CACHE__) || (() => {
  try {
    const raw = localStorage.getItem("linguapath_cms_reels_v3");
    if (raw) {
      const p = JSON.parse(raw);
      if (p?.sheets?.Videos) return p.sheets.Videos;
    }
  } catch (_) {}
  return [];
})();

let cachedHomeStories = (typeof window !== "undefined" && window.__INITIAL_STORIES_CACHE__) || (() => {
  try {
    const raw = localStorage.getItem("linguapath_cms_stories_v3");
    if (raw) {
      const p = JSON.parse(raw);
      if (p?.sheets?.Lessons) return p.sheets.Lessons;
    }
  } catch (_) {}
  return [];
})();

let cachedHomeGames = (typeof window !== "undefined" && window.__INITIAL_GAMES_CACHE__) || (() => {
  try {
    const raw = localStorage.getItem("linguapath_cms_lessons_v3");
    if (raw) {
      const p = JSON.parse(raw);
      if (p?.sheets?.Games) return p.sheets.Games;
    }
  } catch (_) {}
  return [];
})();

let cachedHomeSiteConfig = null;
let homeDatasetsLoaded = cachedHomeReels.length > 0 || cachedHomeStories.length > 0 || cachedHomeGames.length > 0;

function formatReelDuration(sec) {
  const n = Math.max(0, Math.round(Number(sec) || 0));
  const m = Math.floor(n / 60);
  const s = n % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function getReelBadgeMeta(holidayId, type, cfg) {
  const key = String(holidayId || type || "").trim().toLowerCase();
  const activeCfg = cfg || cachedHomeSiteConfig;
  if (activeCfg && Array.isArray(activeCfg.reelCategories)) {
    const found = activeCfg.reelCategories.find(
      (c) => c && String(c.id || "").trim().toLowerCase() === key
    );
    if (found && found.name) {
      const cls = key.includes("daily") || key.includes("grammar")
        ? "reel-tag-daily"
        : key.includes("kids")
          ? "reel-tag-market"
          : "reel-tag-culture";
      return { label: String(found.name), cls };
    }
  }
  if (key.includes("cny")) return { label: "Spring Festival", cls: "reel-tag-culture" };
  if (key.includes("kids")) return { label: "Kids & Fun", cls: "reel-tag-market" };
  if (key.includes("daily")) return { label: "Daily Conversation", cls: "reel-tag-daily" };
  if (key.includes("grammar")) return { label: "Grammar & Tones", cls: "reel-tag-daily" };
  if (key && key !== "reel" && key !== "story") {
    const formatted = key.replace(/[-_]+/g, " ").replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
    return { label: formatted, cls: "reel-tag-culture" };
  }
  return { label: "Story Reel", cls: "reel-tag-culture" };
}

function extractGameIframeSrc(codeOrUrl) {
  if (!codeOrUrl) return "";
  const str = String(codeOrUrl).trim();
  if (str.includes("<iframe")) {
    const match = str.match(/src=["']([^"']+)["']/i);
    if (match && match[1]) return match[1];
  }
  return str;
}

function pickExactFeaturedItems(items, rawFeaturedIds, fallbackSliceCount) {
  const hasExplicitList = Array.isArray(rawFeaturedIds);
  if (!hasExplicitList) {
    return {
      hasExplicitList: false,
      picked: items.slice(0, fallbackSliceCount)
    };
  }
  const picked = [];
  const seen = new Set();
  for (const rawId of rawFeaturedIds) {
    const key = String(rawId || "").trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    const match = items.find((item) => String(item?.id || "").trim().toLowerCase() === key);
    if (match) {
      seen.add(key);
      picked.push(match);
    }
  }
  return {
    hasExplicitList: true,
    picked
  };
}

function applyCountLayoutClass(el, prefix, count) {
  if (!el) return;
  el.classList.remove(`${prefix}-1`, `${prefix}-2`, `${prefix}-3`);
  if (count === 1) el.classList.add(`${prefix}-1`);
  else if (count === 2) el.classList.add(`${prefix}-2`);
  else if (count >= 3) el.classList.add(`${prefix}-3`);
}

function applyHomepageSiteConfig(cfg) {
  if (!cfg || !document.getElementById("homeHeroEyebrow")) return;
  cachedHomeSiteConfig = cfg;
  if (typeof renderLearningHub === "function") {
    renderLearningHub();
  }

  const setText = (id, val) => {
    const el = document.getElementById(id);
    if (el && typeof val === "string" && val.trim()) {
      el.textContent = val;
    }
  };

  setText("homeHeroEyebrow", cfg.heroEyebrow);
  setText("homeHeroTitleLine1", cfg.heroTitleLine1);
  setText("homeHeroTitleHighlight", cfg.heroTitleHighlight);
  setText("homeHeroSubtitle", cfg.heroSubtitle);
  const resolveHeroCtaHref = (label, defaultHref) => {
    const text = String(label || "").trim().toLowerCase();
    if (!text) return defaultHref;
    if (text.includes("lesson") && !text.includes("stor") && !text.includes("reel")) {
      return "subjects.html";
    }
    if (text.includes("stor") || text.includes("reel")) {
      return "story.html";
    }
    if (text.includes("game")) {
      return "#games";
    }
    return defaultHref;
  };
  const primaryCtaEl = document.getElementById("homeHeroPrimaryCta");
  if (primaryCtaEl) {
    setText("homeHeroPrimaryCta", cfg.heroPrimaryCta);
    primaryCtaEl.setAttribute("href", resolveHeroCtaHref(cfg.heroPrimaryCta || primaryCtaEl.textContent, "story.html"));
  }
  const secondaryCtaEl = document.getElementById("homeHeroSecondaryCta");
  if (secondaryCtaEl) {
    setText("homeHeroSecondaryCta", cfg.heroSecondaryCta);
    secondaryCtaEl.setAttribute("href", resolveHeroCtaHref(cfg.heroSecondaryCta || secondaryCtaEl.textContent, "subjects.html"));
  }

  const bannerEl = document.getElementById("homeHeroBannerImg");
  if (bannerEl && cfg.heroBannerUrl) {
    if (window.LinguaBackend && typeof window.LinguaBackend.attachMediaFallback === "function") {
      window.LinguaBackend.attachMediaFallback(bannerEl, cfg.heroBannerUrl, {
        version: cfg.updatedAt || cfg.updated_at || ''
      });
    } else {
      bannerEl.src = backendAssetUrl(cfg.heroBannerUrl);
    }
  }

  setText("homeStoriesLabel", cfg.storiesLabel);
  setText("homeStoriesTitle", cfg.storiesTitle);
  setText("homeStoriesSubtitle", cfg.storiesSubtitle);

  setText("homeReelsLabel", cfg.reelsLabel);
  setText("homeReelsTitle", cfg.reelsTitle);
  setText("homeReelsSubtitle", cfg.reelsSubtitle);

  setText("homeGamesLabel", cfg.gamesLabel);
  setText("homeGamesTitle", cfg.gamesTitle);
  setText("homeGamesSubtitle", cfg.gamesSubtitle);

  setText("homeLessonsLabel", cfg.lessonsLabel);
  setText("homeLessonsTitle", cfg.lessonsTitle);
  setText("homeLessonsSubtitle", cfg.lessonsSubtitle);

  setText("homeLessonsBadge", cfg.lessonsBadge);
  setText("homeLessonsCardTitle", cfg.lessonsCardTitle);
  setText("homeLessonsCardSubtitle", cfg.lessonsCardSubtitle);
  setText("homeLessonsCardDesc", cfg.lessonsCardDesc);
  setText("homeLessonsCta", cfg.lessonsCta);

  const lessonsBulletsEl = document.getElementById("homeLessonsBullets");
  if (lessonsBulletsEl && Array.isArray(cfg.lessonsBullets) && cfg.lessonsBullets.length) {
    lessonsBulletsEl.innerHTML = cfg.lessonsBullets
      .map((item) => `<li><span>✓</span> ${escapeHTML(item)}</li>`)
      .join("");
  }

  const subjectsPreviewEl = document.getElementById("homeSubjectsPreview");
  if (subjectsPreviewEl) {
    const subjectsList =
      window.LinguaBackend && typeof window.LinguaBackend.getVisibleSubjects === "function"
        ? window.LinguaBackend.getVisibleSubjects(cfg)
        : window.LinguaBackend && typeof window.LinguaBackend.getConfiguredSubjects === "function"
          ? window.LinguaBackend.getConfiguredSubjects(cfg, { includeHidden: false })
          : [];
    if (subjectsList.length > 0) {
      subjectsPreviewEl.hidden = false;
      subjectsPreviewEl.innerHTML = subjectsList
        .map((s) => {
          const isActive = s.status === "active";
          return isActive
            ? `<span class="home-subject-item is-active">${escapeHTML(s.nativeGlyph ? `${s.nativeGlyph} ` : "")}${escapeHTML(s.name)}</span>`
            : `<span class="home-subject-item is-soon">${escapeHTML(s.name)} (Soon)</span>`;
        })
        .join(`<span class="home-subject-sep" aria-hidden="true">·</span>`);
    } else {
      subjectsPreviewEl.innerHTML = "";
      subjectsPreviewEl.hidden = true;
    }
  }

  if (homeDatasetsLoaded) {
    renderHomepageFeaturedReels(cfg);
    renderHomepageFeaturedStories(cfg);
    renderHomepageFeaturedGames(cfg);
  }
}

function renderHomepageFeaturedReels(cfg) {
  const grid = document.getElementById("homeFeaturedReelsGrid");
  if (!grid || !homeDatasetsLoaded) return;

  const activeReels = cachedHomeReels.filter((r) => String(r.status || "active").toLowerCase() !== "inactive");
  const { hasExplicitList, picked } = pickExactFeaturedItems(activeReels, cfg?.featuredReelIds, 3);

  if (picked.length === 0) {
    if (hasExplicitList || activeReels.length === 0) {
      grid.innerHTML = "";
      grid.hidden = true;
      applyCountLayoutClass(grid, "reels-count", 0);
    }
    return;
  }

  const visibleReels = picked.slice(0, 6);
  grid.hidden = false;
  applyCountLayoutClass(grid, "reels-count", visibleReels.length);

  grid.innerHTML = visibleReels
    .map((reel) => {
      const title = String(reel.title || "Mandarin Reel");
      const rawVideo = String(reel.video_path || "assets/video/Reels Red Envelope.mp4");
      const parsedVideo =
        window.LinguaBackend && typeof window.LinguaBackend.parseExternalVideoSource === "function"
          ? window.LinguaBackend.parseExternalVideoSource(rawVideo)
          : { isEmbed: false, isExternal: false, streamUrl: "", thumbnailUrl: "" };
      const customRawThumb = canonicalizeHomepageMediaPath(reel.thumbnail_path || "");
      const rawThumb = customRawThumb || (parsedVideo && parsedVideo.thumbnailUrl) || "assets/images/story-poster.jpg";
      const videoUrl = parsedVideo && parsedVideo.isExternal && parsedVideo.streamUrl ? parsedVideo.streamUrl : backendAssetUrl(rawVideo);
      const thumbUrl = backendAssetUrl(rawThumb);
      const duration = formatReelDuration(reel.duration_sec || 30);
      const badge = getReelBadgeMeta(reel.holiday_id, reel.type, cfg);
      const zhLine = String(reel.text_cn || "").slice(0, 26);
      const enDesc = String(reel.text_en || "Bite-sized Chinese video story.");
      const isEmbed = Boolean(parsedVideo && parsedVideo.isEmbed);
      return `
        <article class="reel-card" data-video="${escapeHTML(videoUrl)}" data-raw-video="${escapeHTML(rawVideo)}" data-poster="${escapeHTML(thumbUrl)}" data-raw-poster="${escapeHTML(rawThumb)}" data-is-embed="${isEmbed ? "1" : "0"}" data-title="${escapeHTML(title)}" data-desc="${escapeHTML(enDesc)}">
          <div class="reel-thumbnail-wrap">
            <img class="reel-preview-poster" src="${escapeHTML(thumbUrl)}" data-raw-src="${escapeHTML(rawThumb)}" alt="${escapeHTML(title)}" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="if(window.LinguaBackend&&window.LinguaBackend.handleImgErrorWithFallback){window.LinguaBackend.handleImgErrorWithFallback(this,'assets/images/story-poster.jpg',this.dataset.rawSrc);}else{this.onerror=null;this.src='assets/images/story-poster.jpg';}" />
            ${
              isEmbed
                ? ""
                : `<video class="reel-preview-video" muted loop playsinline preload="none" data-src="${escapeHTML(videoUrl)}" poster="${escapeHTML(thumbUrl)}"></video>`
            }
            <div class="reel-overlay">
              <div class="reel-meta-top">
                <span class="reel-badge-pill ${badge.cls}">${escapeHTML(badge.label)}</span>
                <span class="reel-duration">${escapeHTML(duration)}</span>
              </div>
              <div class="reel-play-btn" aria-label="Play Reel: ${escapeHTML(title)}">
                <span class="play-icon" aria-hidden="true">▶</span>
              </div>
              <div class="reel-meta-bottom">
                <h3 class="reel-card-title">${escapeHTML(title)}</h3>
                ${zhLine ? `<div class="reel-card-chinese">${escapeHTML(zhLine)}</div>` : ""}
                <p class="reel-card-desc">${escapeHTML(enDesc)}</p>
              </div>
            </div>
          </div>
        </article>
      `;
    })
    .join("");

  setupReelsInteractions();
}

function isHomeStoryVisibleToStudents(story) {
  if (!story || typeof story !== "object") return false;
  const raw =
    story.showInStoryPage !== undefined
      ? story.showInStoryPage
      : story.show_in_story_page !== undefined
      ? story.show_in_story_page
      : story["Show In Story Page"] !== undefined
      ? story["Show In Story Page"]
      : story["Show in Story Page"];
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return true;
  }
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "number") return raw !== 0;
  const s = String(raw).trim().toLowerCase();
  if (s === "false" || s === "0" || s === "no" || s === "off" || s === "hidden" || s === "draft") {
    return false;
  }
  return true;
}

function renderHomepageFeaturedStories(cfg) {
  const strip = document.getElementById("homeFeaturedStoriesGrid");
  if (!strip || !homeDatasetsLoaded) return;

  const visibleStoryPool = (cachedHomeStories || []).filter(isHomeStoryVisibleToStudents);
  const { picked } = pickExactFeaturedItems(visibleStoryPool, cfg?.featuredStoryIds, 3);

  if (picked.length === 0) {
    strip.innerHTML = "";
    strip.hidden = true;
    applyCountLayoutClass(strip, "stories-count", 0);
    return;
  }

  const visibleStories = picked.slice(0, 6);
  strip.hidden = false;
  applyCountLayoutClass(strip, "stories-count", visibleStories.length);

  strip.innerHTML = visibleStories
    .map((story) => {
      const sid = String(story.id || "lesson-01");
      const title = String(story.title || sid);
      const zh = String(story.chineseTitle || "");
      const pinyin = String(story.pinyin || "");
      const desc = String(story.description || "Read interactive story scenes and vocabulary.");
      const rawPoster = canonicalizeHomepageMediaPath(story.poster || "assets/images/story-poster.jpg");
      const poster = backendAssetUrl(rawPoster);
      const level = String(story.level || "Beginner");
      return `
        <a href="story.html?id=${encodeURIComponent(sid)}" class="home-featured-story-card">
          <div class="home-featured-story-thumb">
            <img src="${escapeHTML(poster)}" data-raw-src="${escapeHTML(rawPoster)}" alt="${escapeHTML(title)}" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="if(window.LinguaBackend&&window.LinguaBackend.handleImgErrorWithFallback){window.LinguaBackend.handleImgErrorWithFallback(this,'assets/images/story-poster.jpg',this.dataset.rawSrc);}else{this.onerror=null;this.src='assets/images/story-poster.jpg';}" />
          </div>
          <div class="home-featured-story-body">
            <span class="home-featured-story-kicker">Featured Story · ${escapeHTML(level)}</span>
            <h3>${escapeHTML(title)}${zh ? ` <span class="zh-sub">${escapeHTML(zh)}</span>` : ""}</h3>
            ${pinyin ? `<div class="home-featured-story-pinyin">${escapeHTML(pinyin)}</div>` : ""}
            <p>${escapeHTML(desc)}</p>
          </div>
        </a>
      `;
    })
    .join("");
}

function renderHomepageFeaturedGames(cfg) {
  const container = document.getElementById("homeFeaturedGamesContainer");
  if (!container || !homeDatasetsLoaded) return;

  const activeGames = cachedHomeGames
    .filter((g) => {
      const v = g && g.active;
      if (v === false || v === 0) return false;
      const s = String(v ?? "TRUE").trim().toLowerCase();
      return s !== "false" && s !== "0" && s !== "hidden" && s !== "inactive";
    })
    .sort((a, b) => (Number(a.order) || 999) - (Number(b.order) || 999));

  const { hasExplicitList, picked } = pickExactFeaturedItems(activeGames, cfg?.featuredGameIds, 1);

  if (picked.length === 0) {
    if (hasExplicitList || activeGames.length === 0) {
      container.innerHTML = "";
      container.hidden = true;
      applyCountLayoutClass(container, "games-count", 0);
    }
    return;
  }

  const cardsHtml = picked
    .slice(0, 6)
    .map((game) => {
      const src = extractGameIframeSrc(game.embed_code || game.embed_url);
      if (!src) return "";
      const title = String(game.title || "Wordwall Interactive Game");
      return `
        <div class="game-iframe-wrapper">
          <iframe
            style="max-width:100%"
            src="${escapeHTML(src)}"
            width="${Number(game.width) || 500}"
            height="${Number(game.height) || 380}"
            frameborder="0"
            allowfullscreen
            class="game-iframe"
            title="${escapeHTML(title)}"
            loading="lazy"
          ></iframe>
        </div>
      `;
    })
    .filter(Boolean);

  if (!cardsHtml.length) {
    container.innerHTML = "";
    container.hidden = true;
    applyCountLayoutClass(container, "games-count", 0);
    return;
  }

  container.hidden = false;
  applyCountLayoutClass(container, "games-count", cardsHtml.length);
  container.innerHTML = cardsHtml.join("");
}

async function initHomepageHydration() {
  if (!document.getElementById("homeHeroEyebrow")) return;

  if (homeDatasetsLoaded) {
    renderHomepageFeaturedReels(cachedHomeSiteConfig);
    renderHomepageFeaturedStories(cachedHomeSiteConfig);
    renderHomepageFeaturedGames(cachedHomeSiteConfig);
  }

  window.addEventListener("lingua-site-config-change", (e) => {
    if (e && e.detail) {
      applyHomepageSiteConfig(e.detail);
    }
  });

  window.addEventListener("linguapath-content-change", (e) => {
    const detail = e && e.detail;
    if (!detail || !detail.sheets) return;
    if (detail.domain === "reels" && Array.isArray(detail.sheets.Videos)) {
      cachedHomeReels = detail.sheets.Videos;
      homeDatasetsLoaded = true;
      renderHomepageFeaturedReels(cachedHomeSiteConfig || window.LinguaAuth?.getSiteConfig?.());
    } else if (detail.domain === "stories" && Array.isArray(detail.sheets.Lessons)) {
      cachedHomeStories = detail.sheets.Lessons;
      homeDatasetsLoaded = true;
      renderHomepageFeaturedStories(cachedHomeSiteConfig || window.LinguaAuth?.getSiteConfig?.());
    } else if (detail.domain === "lessons" && Array.isArray(detail.sheets.Games)) {
      cachedHomeGames = detail.sheets.Games;
      homeDatasetsLoaded = true;
      renderHomepageFeaturedGames(cachedHomeSiteConfig || window.LinguaAuth?.getSiteConfig?.());
    }
  });

  // Fast non-blocking hydration: load cached/JSON site-config + datasets in parallel without waiting 4.5s for auth
  try {
    const siteCfgPromise =
      window.LinguaBackend && typeof window.LinguaBackend.loadSiteConfigFast === "function"
        ? window.LinguaBackend.loadSiteConfigFast().catch(() => null)
        : fetch("data/site-config.json", { cache: "no-cache" })
            .then((r) => (r.ok ? r.json() : null))
            .catch(() => null);

    let datasetsPromise;
    if (window.LinguaContentStore) {
      datasetsPromise = Promise.allSettled([
        window.LinguaContentStore.loadReelsWorkbook(),
        window.LinguaContentStore.loadStoriesWorkbook(),
        window.LinguaContentStore.loadLessonsWorkbook()
      ]).then(([reelsRes, storiesRes, lessonsRes]) => {
        if (reelsRes.status === "fulfilled" && reelsRes.value?.sheets?.Videos) {
          cachedHomeReels = reelsRes.value.sheets.Videos;
        }
        if (storiesRes.status === "fulfilled" && storiesRes.value?.sheets?.Lessons) {
          cachedHomeStories = storiesRes.value.sheets.Lessons;
        }
        if (lessonsRes.status === "fulfilled" && lessonsRes.value?.sheets?.Games) {
          cachedHomeGames = lessonsRes.value.sheets.Games;
        }
      });
    } else {
      datasetsPromise = Promise.allSettled([
        cachedHomeReels.length ? Promise.resolve(null) : fetch("data/reels_stories.json", { cache: "no-cache" }).then((r) => (r.ok ? r.json() : null)),
        cachedHomeStories.length ? Promise.resolve(null) : fetch("data/stories.json", { cache: "no-cache" }).then((r) => (r.ok ? r.json() : null)),
        cachedHomeGames.length ? Promise.resolve(null) : fetch("data/lessons.json", { cache: "no-cache" }).then((r) => (r.ok ? r.json() : null))
      ]).then(([fbReels, fbStories, fbLessons]) => {
        if (!cachedHomeReels.length && fbReels.status === "fulfilled" && fbReels.value?.sheets?.Videos) {
          cachedHomeReels = fbReels.value.sheets.Videos;
        }
        if (!cachedHomeStories.length && fbStories.status === "fulfilled" && fbStories.value?.sheets?.Lessons) {
          cachedHomeStories = fbStories.value.sheets.Lessons;
        }
        if (!cachedHomeGames.length && fbLessons.status === "fulfilled" && fbLessons.value?.sheets?.Games) {
          cachedHomeGames = fbLessons.value.sheets.Games;
        }
      });
    }

    const [fastCfg] = await Promise.all([siteCfgPromise, datasetsPromise]);
    homeDatasetsLoaded = true;

    const activeCfg =
      fastCfg ||
      (window.LinguaAuth && typeof window.LinguaAuth.getSiteConfig === "function"
        ? window.LinguaAuth.getSiteConfig()
        : null) ||
      cachedHomeSiteConfig;

    if (activeCfg) {
      applyHomepageSiteConfig(activeCfg);
    } else {
      renderHomepageFeaturedReels(cachedHomeSiteConfig);
      renderHomepageFeaturedStories(cachedHomeSiteConfig);
      renderHomepageFeaturedGames(cachedHomeSiteConfig);
    }
  } catch (err) {
    console.warn("Homepage hydration fallback:", err);
  }
}


/* =========================================================
   HANZIWRITER STROKE ENGINE & ANIMATION MODULE (main.js)
   Initializes HanziWriter with pre-bundled hanzi-data.js
   stroke vectors and ensures container element is mounted
   and visible before constructing the writer instance.
========================================================= */

let activeFlashcardWriter = null;

/**
 * Checks whether a DOM element is mounted in document.body
 * and visible with positive layout dimensions.
 */
function isElementMountedAndVisible(element) {
  if (!element || !(element instanceof Element)) return false;
  if (!document.body.contains(element)) return false;

  const style = window.getComputedStyle(element);
  if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
    return false;
  }

  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

/**
 * Waits until container element is properly mounted and visible
 * before executing callback, preventing 0-dimension canvas/SVG
 * non-rendering stroke bugs in HanziWriter.
 */
function waitForContainerMountedAndVisible(container, callback, maxFrames = 30) {
  if (!container) return;
  let frameCount = 0;

  function poll() {
    frameCount++;
    if (isElementMountedAndVisible(container)) {
      callback();
    } else if (frameCount < maxFrames) {
      requestAnimationFrame(poll);
    } else {
      // Fallback: Ensure container has explicit dimensions if layout is delayed
      if (container.getBoundingClientRect().width === 0) {
        container.style.minWidth = "180px";
        container.style.minHeight = "180px";
      }
      callback();
    }
  }

  requestAnimationFrame(poll);
}

/**
 * Initializes HanziWriter for a container and Chinese character.
 * Ensures the character data is properly resolved with the
 * corresponding stroke vectors from window.EMBEDDED_HANZI_DATA (hanzi-data.js),
 * and that the container is mounted and visible before calling constructor.
 *
 * @param {HTMLElement|string} containerElementOrId
 * @param {string|object} characterInput
 * @param {object} customOptions
 * @returns {Promise<object>} Resolves with the HanziWriter instance
 */
function initHanziWriter(containerElementOrId, characterInput, customOptions = {}) {
  return new Promise((resolve, reject) => {
    const container = typeof containerElementOrId === "string"
      ? document.getElementById(containerElementOrId)
      : containerElementOrId;

    if (!container) {
      console.warn("[HanziWriter] Container element not found:", containerElementOrId);
      return reject(new Error("Container element not found"));
    }

    if (typeof window.HanziWriter === "undefined") {
      console.warn("[HanziWriter] window.HanziWriter library is not loaded.");
      return reject(new Error("HanziWriter library not loaded"));
    }

    // Extract single valid Chinese Hanzi character from input
    const rawChar = (typeof characterInput === "object" && characterInput !== null)
      ? (characterInput.character || characterInput.char || characterInput.word || characterInput.title || "早")
      : String(characterInput || "早");

    const matched = rawChar.match(/[\u4e00-\u9fa5]/);
    const validChar = matched ? matched[0] : "早";

    // Wait until the container is properly mounted and visible in the DOM
    waitForContainerMountedAndVisible(container, () => {
      try {
        container.innerHTML = "";

        const rect = container.getBoundingClientRect();
        const computedSize = Math.round(Math.min(rect.width || 200, rect.height || 200));
        const finalSize = computedSize > 40 ? computedSize : 200;

        const writerConfig = {
          width: customOptions.width || finalSize,
          height: customOptions.height || finalSize,
          padding: customOptions.padding !== undefined ? customOptions.padding : 10,
          showOutline: customOptions.showOutline !== undefined ? customOptions.showOutline : true,
          showCharacter: customOptions.showCharacter !== undefined ? customOptions.showCharacter : false,
          strokeColor: customOptions.strokeColor || "#ea580c",
          outlineColor: customOptions.outlineColor || "rgba(234, 88, 12, 0.28)",
          drawingWidth: customOptions.drawingWidth || 16,
          strokeAnimationSpeed: customOptions.strokeAnimationSpeed || 1.25,
          delayBetweenStrokes: customOptions.delayBetweenStrokes || 200,

          // Initialize character data with stroke vectors from loaded hanzi-data.js
          charDataLoader: function (charToLoad, onComplete, onError) {
            if (window.EMBEDDED_HANZI_DATA && window.EMBEDDED_HANZI_DATA[charToLoad]) {
              onComplete(window.EMBEDDED_HANZI_DATA[charToLoad]);
              return;
            }

            // Fallback: network fetch if character is outside pre-bundled curriculum
            fetch(`https://cdn.jsdelivr.net/npm/hanzi-writer-data@2.0.1/${encodeURIComponent(charToLoad)}.json`)
              .then(res => {
                const ct = res && res.headers ? String(res.headers.get("content-type") || "") : "";
                if (!res.ok || /text\/html/i.test(ct)) throw new Error(`HTTP ${res.status}`);
                return res.json();
              })
              .then(data => onComplete(data))
              .catch(err => {
                console.warn(`[HanziWriter] Remote stroke data fetch notice for ${charToLoad}:`, err);
                if (typeof onError === "function") onError(err);
              });
          },

          onLoadCharDataError: function (err) {
            console.warn(`[HanziWriter] Error loading char data for ${validChar}:`, err);
            if (customOptions.onLoadCharDataError) customOptions.onLoadCharDataError(err);
          },

          onLoadCharDataSuccess: function (data) {
            if (customOptions.onLoadCharDataSuccess) customOptions.onLoadCharDataSuccess(data);
          }
        };

        const writer = window.HanziWriter.create(container, validChar, writerConfig);
        resolve(writer);
      } catch (err) {
        console.warn("[HanziWriter] Constructor instantiation error:", err);
        reject(err);
      }
    });
  });
}

function playFlashcardStrokeAnimation() {
  const card = reviewQueue[currentReviewIndex];
  if (!card) return;

  const frontChar = document.getElementById("cardFrontChar");
  const frontWriterBox = document.getElementById("cardFrontWriterContainer");
  const strokeBtn = document.getElementById("cardFrontStrokeBtn");

  if (!frontWriterBox) return;

  if (strokeBtn) {
    strokeBtn.textContent = "⏳ Loading...";
    strokeBtn.disabled = true;
  }

  // Ensure container is mounted and visible before initializing HanziWriter
  frontWriterBox.style.display = "flex";
  if (frontChar) frontChar.style.display = "none";

  initHanziWriter(frontWriterBox, card.character, {
    width: 200,
    height: 200,
    showOutline: true,
    showCharacter: false,
    strokeColor: "#ea580c",
    outlineColor: "rgba(234, 88, 12, 0.28)",
    strokeAnimationSpeed: 1.2
  })
    .then((writer) => {
      activeFlashcardWriter = writer;
      if (strokeBtn) {
        strokeBtn.textContent = "▶ Replay";
        strokeBtn.disabled = false;
      }
      writer.animateCharacter({
        onComplete: () => {
          if (strokeBtn) strokeBtn.textContent = "✍️ Stroke Order";
        }
      });
    })
    .catch((err) => {
      console.warn("Flashcard HanziWriter error:", err);
      if (frontChar) frontChar.style.display = "";
      if (frontWriterBox) frontWriterBox.style.display = "none";
      if (strokeBtn) {
        strokeBtn.textContent = "✍️ Stroke Order";
        strokeBtn.disabled = false;
      }
    });
}

// Expose HanziWriter module globally
window.initHanziWriter = initHanziWriter;
window.isElementMountedAndVisible = isElementMountedAndVisible;
window.waitForContainerMountedAndVisible = waitForContainerMountedAndVisible;
window.LinguaHanziWriter = {
  init: initHanziWriter,
  isElementMountedAndVisible,
  waitForContainerMountedAndVisible,
  getActiveFlashcardWriter: () => activeFlashcardWriter
};

/* =========================================================
   GLOBAL DEBUG ACCESS
========================================================= */

window.linguaPath = {

  getWorkbook: () => workbook,

  getLessonData: () => lessonData,

  getVocabularyData: () => vocabularyData,

  getStoryData: () => storyData,

  getExercisesData: () => exercisesData,

  getWritingData: () => writingData,

  startReviewMode: () => startReviewMode(),

  closeReviewModal: () => closeReviewModal(),

  getReviewQueue: () => reviewQueue,

  initHanziWriter: (container, char, options) => initHanziWriter(container, char, options),

  getActiveFlashcardWriter: () => activeFlashcardWriter

};

