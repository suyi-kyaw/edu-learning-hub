/* =========================================================
   JiedeEdu - Story Lesson JavaScript
   ========================================================= */


/* =========================================================
   CONFIGURATION
   ========================================================= */

const EXCEL_FILE = "data/stories.xlsx";

let currentLoadedLessonId = "lesson-01";
let currentLoadedLesson = null;
let currentLoadedAllLessons = [];

let cachedStoryWorkbook = {
  loaded: false,
  lessons: [],
  allStoryRows: [],
  allVocabularyRows: [],
  allExerciseRows: []
};

function normalizeStoryLessonId(value) {
  return String(value || "").trim().toLowerCase().replace(/[^a-z0-9]/g, "");
}

function storyIdsMatch(a, b) {
  const normA = normalizeStoryLessonId(a);
  const normB = normalizeStoryLessonId(b);
  if (!normA && !normB) return false;
  return (
    normA === normB ||
    normA === normalizeStoryLessonId(`lesson-${normB}`) ||
    normA === normalizeStoryLessonId(`lesson-0${normB}`) ||
    normB === normalizeStoryLessonId(`lesson-${normA}`) ||
    normB === normalizeStoryLessonId(`lesson-0${normA}`) ||
    String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase()
  );
}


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

function backendApiUrl(path) {
  if (window.LinguaBackend && typeof window.LinguaBackend.apiUrl === "function") {
    return window.LinguaBackend.apiUrl(path);
  }
  return path;
}

function canonicalizeStoryAssetPath(path) {
  let clean = String(path || "").trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (!clean) return "";
  if (/^\/?assets\/images\/(story2-(?:poster|0[1-5]))\.jpg$/i.test(clean)) {
    clean = clean.replace(/^\/+/, "").replace(/\.jpg$/i, ".svg");
  }
  return clean;
}

function backendAssetUrl(path) {
  const canonical = canonicalizeStoryAssetPath(path);
  if (window.LinguaBackend && typeof window.LinguaBackend.assetUrl === "function") {
    return window.LinguaBackend.assetUrl(canonical);
  }
  return canonical;
}

function backendAvailable() {
  if (window.LinguaBackend && typeof window.LinguaBackend.hasBackend === "function") {
    return window.LinguaBackend.hasBackend();
  }
  return true;
}

function getStoryFallbackSvg(chinese, pinyin, english) {
  const c = escapeHTML(chinese || "中文故事");
  const p = escapeHTML(pinyin || "Zhōngwén Gùshì");
  const e = escapeHTML(english || "Chinese Story");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 400" width="100%" height="100%">
    <defs>
      <linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#fff7ed" />
        <stop offset="100%" stop-color="#ffedd5" />
      </linearGradient>
    </defs>
    <rect width="600" height="400" fill="url(#g)" rx="16" />
    <circle cx="300" cy="130" r="54" fill="#fb923c" fill-opacity="0.2" />
    <text x="300" y="150" font-size="52" text-anchor="middle">📖</text>
    <text x="300" y="240" font-family="'Noto Serif SC', 'Songti SC', serif" font-weight="bold" font-size="34" fill="#9a3412" text-anchor="middle">${c}</text>
    <text x="300" y="285" font-family="system-ui, sans-serif" font-weight="600" font-size="18" fill="#ea580c" text-anchor="middle">${p}</text>
    <text x="300" y="325" font-family="system-ui, sans-serif" font-size="16" fill="#78350f" text-anchor="middle">${e}</text>
  </svg>`;
  return "data:image/svg+xml;utf8," + encodeURIComponent(svg);
}


function getValue(
  row,
  ...keys
) {

  for (const key of keys) {

    if (
      row[key] !== undefined &&
      row[key] !== null &&
      String(row[key]).trim() !== ""
    ) {

      return row[key];

    }

  }


  return "";

}


function filterByLesson(
  rows,
  lessonId
) {
  const norm = str => String(str || "").trim().toLowerCase().replace(/[^a-z0-9]/g, "");
  const targetNorm = norm(lessonId);

  return rows.filter(
    row => {
      const rowLessonId =
        getValue(
          row,
          "lessonId",
          "LessonId",
          "Lesson ID",
          "lessonID",
          "id",
          "ID"
        );
      const rNorm = norm(rowLessonId);
      return (
        rNorm === targetNorm ||
        rNorm === norm(`lesson-${targetNorm}`) ||
        rNorm === norm(`lesson-0${targetNorm}`) ||
        String(rowLessonId).trim().toLowerCase() === String(lessonId).trim().toLowerCase()
      );
    }
  );
}


function sortByOrder(
  rows
) {

  return [...rows].sort(
    (a, b) => {

      const orderA =
        Number(
          getValue(
            a,
            "order",
            "Order",
            "sequence",
            "Sequence"
          )
        ) || 0;


      const orderB =
        Number(
          getValue(
            b,
            "order",
            "Order",
            "sequence",
            "Sequence"
          )
        ) || 0;


      return orderA - orderB;

    }
  );

}


/* =========================================================
   MOBILE NAVIGATION
   ========================================================= */

function initializeMobileMenu() {
  // Handled universally by header.js via document-level event delegation
}


/* =========================================================
   AUDIO & SPEECH MANAGEMENT
   ========================================================= */

let currentPlayingButton = null;
let currentAudioInstance = null;

function stopCurrentStoryAudio() {

  if (window.LinguaAudio && typeof window.LinguaAudio.stop === "function") {
    try {
      window.LinguaAudio.stop();
    } catch (_) {}
  }

  if (currentAudioInstance) {

    try {

      currentAudioInstance.pause();
      currentAudioInstance.currentTime = 0;

    } catch (e) {
      /* ignore */
    }

    currentAudioInstance = null;

  }

  if (window.LinguaAudio && typeof window.LinguaAudio.stop === "function") {
    try {
      window.LinguaAudio.stop();
    } catch (_) {}
  }

  if ("speechSynthesis" in window) {

    window.speechSynthesis.cancel();

  }

  if (currentPlayingButton) {

    currentPlayingButton.textContent =
      currentPlayingButton.id === "fullStoryAudioBtn"
        ? "▶ Play Full Story"
        : "▶ Play";
    currentPlayingButton.classList.remove("playing");
    currentPlayingButton.classList.remove("is-loading");
    currentPlayingButton = null;

  }

}

function stopAllStoryPlayback() {
  stopCurrentStoryAudio();

  const videoElement = document.getElementById("lessonVideo");
  if (videoElement) {
    try {
      videoElement.pause();
      videoElement.currentTime = 0;
    } catch (e) {
      /* ignore */
    }
  }

  const fullStoryBtn = document.getElementById("fullStoryAudioBtn");
  if (fullStoryBtn) {
    fullStoryBtn.textContent = "▶ Play Full Story";
    fullStoryBtn.classList.remove("playing");
  }
}

function speakText(
  text,
  button
) {
  if (!text) return;

  stopCurrentStoryAudio();

  if (window.LinguaAudio && typeof window.LinguaAudio.speak === "function") {
    if (button) {
      currentPlayingButton = button;
      button.textContent = "⏸ Playing...";
      button.classList.add("playing");
    }
    window.LinguaAudio.speak(
      text,
      () => {},
      () => {
        if (button) {
          button.textContent = "▶ Play";
          button.classList.remove("playing");
          if (currentPlayingButton === button) currentPlayingButton = null;
        }
      },
      0.90
    );
    return;
  }

  if (
    !("speechSynthesis" in window)
  ) {

    return;
  }

  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = "zh-CN";
  utterance.rate = 0.82;
  utterance.pitch = 1;

  if (button) {
    currentPlayingButton = button;
    button.textContent = "⏸ Playing...";
    button.classList.add("playing");

    utterance.onend = () => {
      button.textContent = "▶ Play";
      button.classList.remove("playing");
      if (currentPlayingButton === button) {
        currentPlayingButton = null;
      }
    };

    utterance.onerror = () => {
      button.textContent = "▶ Play";
      button.classList.remove("playing");
      if (currentPlayingButton === button) {
        currentPlayingButton = null;
      }
    };
  }

  window.speechSynthesis.speak(utterance);
}


/* =========================================================
   AUDIO FEEDBACK SOUNDS (EXERCISES)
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


/* =========================================================
   PLAY AUDIO
   ========================================================= */

function playAudio(
  audioPath,
  text,
  button
) {

  /* If already playing this exact button, clicking it toggles off */
  if (button && currentPlayingButton === button) {

    stopCurrentStoryAudio();
    return;

  }

  stopCurrentStoryAudio();

  if (window.LinguaAudio) {
    const idleLabel = button && button.id === "fullStoryAudioBtn" ? "▶ Play Full Story" : "▶ Play";
    if (button) {
      currentPlayingButton = button;
      button.textContent = audioPath ? "⏳ Loading…" : "⏸ Playing...";
      button.classList.add("playing");
      if (audioPath) button.classList.add("is-loading");
    }
    const resolvedAudioUrl = audioPath ? backendAssetUrl(audioPath) : "";
    window.LinguaAudio.playFile(
      resolvedAudioUrl,
      text,
      (mode) => {
        if (button && currentPlayingButton === button) {
          button.classList.remove("is-loading");
          button.textContent = mode === "tts" ? "🔊 Voice…" : "⏸ Playing...";
        }
      },
      () => {
        if (button) {
          button.textContent = idleLabel;
          button.classList.remove("playing");
          button.classList.remove("is-loading");
          if (currentPlayingButton === button) currentPlayingButton = null;
        }
      },
      {
        slowTimeoutMs: 4500,
        onLoading: () => {
          if (button && currentPlayingButton === button) {
            button.textContent = "⏳ Loading…";
            button.classList.add("is-loading");
          }
        },
        onFallback: () => {
          if (button && currentPlayingButton === button) {
            button.classList.remove("is-loading");
            button.textContent = "🔊 Voice…";
          }
        }
      }
    );
    return;
  }

  if (audioPath) {
    const audio =
      window.LinguaBackend && typeof window.LinguaBackend.createAudioWithFallback === "function"
        ? window.LinguaBackend.createAudioWithFallback(audioPath)
        : new Audio(backendAssetUrl(audioPath));
    currentAudioInstance = audio;

    if (button) {
      currentPlayingButton = button;
      button.textContent = "⏸ Playing...";
      button.classList.add("playing");

      audio.addEventListener("ended", () => {
        button.textContent = "▶ Play";
        button.classList.remove("playing");
        if (currentPlayingButton === button) {
          currentPlayingButton = null;
        }
        currentAudioInstance = null;
      });

      audio.addEventListener("error", () => {
        speakText(text, button);
      });
    }

    audio.play().catch(() => {
      speakText(text, button);
    });
    return;
  }

  speakText(text, button);

}


/* =========================================================
   RENDER LESSON HEADER
   ========================================================= */

function renderLessonHeader(
  lesson
) {

  const title =
    getValue(
      lesson,
      "title",
      "Title"
    );


  const chineseTitle =
    getValue(
      lesson,
      "chineseTitle",
      "ChineseTitle",
      "Chinese Title"
    );


  const pinyin =
    getValue(
      lesson,
      "pinyin",
      "Pinyin"
    );


  const meaning =
    getValue(
      lesson,
      "meaning",
      "Meaning"
    );


  const description =
    getValue(
      lesson,
      "description",
      "Description"
    );


  const titleElement =
    document.getElementById(
      "storyTitle"
    );


  const pinyinElement =
    document.getElementById(
      "storyPinyin"
    );


  const meaningElement =
    document.getElementById(
      "storyMeaning"
    );


  const descriptionElement =
    document.getElementById(
      "storyDescription"
    );


  if (titleElement) {

    titleElement.textContent =
      chineseTitle ||
      title ||
      "Chinese Story";

  }


  if (pinyinElement) {

    pinyinElement.textContent =
      pinyin;

  }


  if (meaningElement) {

    meaningElement.textContent =
      meaning;

  }


  if (descriptionElement) {

    descriptionElement.textContent =
      description ||
      "Watch the story, understand the images, read the sentences, learn the vocabulary, and complete the exercises.";

  }


  document.title =
    `JiedeEdu | ${title || "Chinese Story Lesson"}`;

}


/* =========================================================
   RENDER VIDEO
   ========================================================= */

function renderVideo(
  lesson,
  storyRows = []
) {

  const videoElement =
    document.getElementById(
      "lessonVideo"
    );


  const videoTitle =
    document.getElementById(
      "videoTitle"
    );


  const videoCard =
    videoElement ? videoElement.closest(".video-card") : null;


  const coverEl =
    document.getElementById(
      "storyVideoCover"
    );


  const coverImg =
    document.getElementById(
      "storyVideoCoverImg"
    );


  const coverLabel =
    document.getElementById(
      "storyVideoCoverLabel"
    );


  const coverPlayWrap =
    coverEl ? coverEl.querySelector(".story-video-cover-play") : null;


  const rawVideo =
    getValue(
      lesson,
      "video",
      "Video",
      "videoUrl",
      "video_url",
      "VideoUrl",
      "video_path",
      "videoPath",
      "VideoPath"
    );

  const rawId = String(getValue(lesson, "id", "ID", "lessonId") || "").trim().toLowerCase();
  const normalizedVideo = (() => {
    let clean = String(rawVideo || "").trim().replace(/\\/g, "/").replace(/^\.\//, "");
    if (!clean) return "";
    if (/^\/?public\/assets\/aistudio\//i.test(clean)) {
      if (/story[-_]?0?1/i.test(clean)) return "assets/video/story-01-mx1f0puh-re52.mp4";
      if (/story[-_]?0?2/i.test(clean)) return "assets/video/story-02-mx1m2kuq-974q.mp4";
    }
    if (!/[/:]/.test(clean) && /\.(mp4|webm|mov|m4v)$/i.test(clean)) {
      return `assets/video/${clean}`;
    }
    return clean;
  })();

  const rawPoster =
    getValue(
      lesson,
      "poster",
      "Poster",
      "posterUrl",
      "poster_url",
      "PosterUrl",
      "thumbnail_path",
      "thumbnailPath"
    );


  const title =
    getValue(
      lesson,
      "title",
      "Title"
    );


  const chineseTitle =
    getValue(
      lesson,
      "chineseTitle",
      "ChineseTitle",
      "Chinese Title"
    );


  const pinyin =
    getValue(
      lesson,
      "pinyin",
      "Pinyin"
    );


  const meaning =
    getValue(
      lesson,
      "meaning",
      "Meaning"
    );


  const firstSceneImage = Array.isArray(storyRows)
    ? (() => {
        for (const r of storyRows) {
          const imgVal = getValue(r || {}, "image", "Image");
          if (imgVal) return imgVal;
        }
        return "";
      })()
    : "";


  const fallbackCoverSvg = getStoryFallbackSvg(
    chineseTitle || title || "中文故事",
    pinyin || "",
    meaning || title || "Chinese Story"
  );


  const coverCandidates = [];
  const pushCoverCandidate = (rawUrl) => {
    const clean = String(rawUrl || "").trim();
    if (!clean) return;
    const resolved = backendAssetUrl(clean);
    if (resolved && !coverCandidates.includes(resolved)) {
      coverCandidates.push(resolved);
    }
  };

  pushCoverCandidate(rawPoster);
  pushCoverCandidate(firstSceneImage);
  if (rawId === "lesson-02" || rawId === "story_02" || rawId === "story-02") {
    pushCoverCandidate("assets/images/story-02-cover-mx1m2p1a-t0gs.jpg");
  }
  if (rawId === "lesson-03" || rawId === "story_03" || rawId === "story-03") {
    pushCoverCandidate("assets/images/story-03-cover-taxi.jpg");
  }
  pushCoverCandidate("assets/images/story-01-cover-mx1lzo87-kjr0.jpg");
  coverCandidates.push(fallbackCoverSvg);


  if (videoCard) {
    const existingBanner = videoCard.querySelector("#lessonVideoStatusBanner");
    if (existingBanner) existingBanner.remove();
  }


  const showVideoStatus = (message, isError) => {
    if (!videoCard) return;
    let banner = videoCard.querySelector("#lessonVideoStatusBanner");
    if (!banner) {
      banner = document.createElement("div");
      banner.id = "lessonVideoStatusBanner";
      const captionEl = videoCard.querySelector(".video-caption");
      if (captionEl && captionEl.parentNode) {
        captionEl.parentNode.insertBefore(banner, captionEl);
      } else {
        videoCard.appendChild(banner);
      }
    }
    banner.className = isError ? "video-status-banner is-error" : "video-status-banner";
    banner.textContent = message;
  };


  const hideCoverOverlay = () => {
    if (!coverEl) return;
    coverEl.classList.add("is-hidden");
    coverEl.setAttribute("aria-hidden", "true");
  };

  const showCoverOverlay = () => {
    if (!coverEl) return;
    coverEl.hidden = false;
    coverEl.classList.remove("is-hidden");
    coverEl.setAttribute("aria-hidden", "false");
  };

  if (coverImg) {
    let candidateIdx = 0;
    const applyNextCover = () => {
      if (candidateIdx >= coverCandidates.length) {
        coverImg.onerror = null;
        return;
      }
      const nextCand = coverCandidates[candidateIdx++];
      if (window.LinguaBackend && typeof window.LinguaBackend.resetMediaFallbackState === "function") {
        window.LinguaBackend.resetMediaFallbackState(coverImg);
      }
      coverImg.src = nextCand;
    };
    coverImg.onerror = () => {
      if (window.LinguaBackend && typeof window.LinguaBackend.tryNextMediaFallback === "function") {
        if (window.LinguaBackend.tryNextMediaFallback(coverImg)) {
          return;
        }
      }
      applyNextCover();
    };
    coverImg.alt = `${title || chineseTitle || "Chinese Story"} cover preview`;
    applyNextCover();
  }

  if (coverLabel) {
    coverLabel.textContent = normalizedVideo
      ? `Watch: ${title || chineseTitle || "Chinese Story"}`
      : "Video Preview Unavailable";
  }
  if (coverPlayWrap) {
    coverPlayWrap.style.display = normalizedVideo ? "" : "none";
  }

  const parsedVideo =
    window.LinguaBackend && typeof window.LinguaBackend.parseExternalVideoSource === "function"
      ? window.LinguaBackend.parseExternalVideoSource(normalizedVideo)
      : { isEmbed: false, isExternal: false, streamUrl: "", embedUrl: "", autoplayEmbedUrl: "", thumbnailUrl: "" };
  const isEmbedVideo = Boolean(parsedVideo && parsedVideo.isEmbed && parsedVideo.embedUrl);

  const stageEl = document.getElementById("storyVideoStage") || (videoElement ? videoElement.parentElement : null);
  const removeExistingStoryEmbed = () => {
    const prevEmbed = document.getElementById("lessonVideoEmbed");
    if (prevEmbed) {
      prevEmbed.src = "about:blank";
      prevEmbed.remove();
    }
  };
  removeExistingStoryEmbed();

  if (parsedVideo && parsedVideo.thumbnailUrl && !rawPoster) {
    pushCoverCandidate(parsedVideo.thumbnailUrl);
  }

  if (videoElement) {
    videoElement.onerror = null;
    videoElement.onloadedmetadata = null;
    videoElement.onplay = null;
    videoElement.onplaying = null;
    videoElement.setAttribute("playsinline", "");
    if (window.LinguaBackend && typeof window.LinguaBackend.resetMediaFallbackState === "function") {
      window.LinguaBackend.resetMediaFallbackState(videoElement);
    }

    const resolvedPoster = coverCandidates[0] || "";
    if (resolvedPoster && !/^data:image\/svg\+xml/i.test(resolvedPoster)) {
      if (window.LinguaBackend && typeof window.LinguaBackend.resolvePosterWithFallback === "function") {
        window.LinguaBackend.resolvePosterWithFallback(videoElement, rawPoster || resolvedPoster, "assets/images/story-01-cover-mx1lzo87-kjr0.jpg");
      } else {
        videoElement.poster = resolvedPoster;
      }
    } else {
      videoElement.removeAttribute("poster");
    }

    if (isEmbedVideo && stageEl) {
      videoElement.pause();
      videoElement.removeAttribute("src");
      try {
        videoElement.load();
      } catch (e) {}
      videoElement.hidden = true;
      videoElement.style.display = "none";

      const iframe = document.createElement("iframe");
      iframe.id = "lessonVideoEmbed";
      iframe.className = "story-video story-video-embed";
      iframe.title = `${title || chineseTitle || "Chinese Story"} Video`;
      iframe.setAttribute("allow", "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen");
      iframe.setAttribute("allowfullscreen", "");
      iframe.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
      iframe.setAttribute("data-fs-title", title || chineseTitle || "Story Video");
      iframe.dataset.embedSrc = parsedVideo.embedUrl;
      iframe.dataset.autoplayEmbedSrc = parsedVideo.autoplayEmbedUrl || parsedVideo.embedUrl;

      if (coverEl && coverEl.parentElement === stageEl) {
        stageEl.insertBefore(iframe, coverEl);
      } else {
        stageEl.appendChild(iframe);
      }

      showCoverOverlay();
      if (coverEl) {
        const startEmbedPlayback = () => {
          hideCoverOverlay();
          if (!iframe.getAttribute("src")) {
            iframe.setAttribute("src", iframe.dataset.autoplayEmbedSrc || iframe.dataset.embedSrc);
          }
        };
        coverEl.onclick = startEmbedPlayback;
        coverEl.onkeydown = (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            startEmbedPlayback();
          }
        };
      } else {
        iframe.setAttribute("src", iframe.dataset.embedSrc);
      }
    } else if (normalizedVideo) {
      videoElement.hidden = false;
      videoElement.style.display = "";
      showCoverOverlay();
      const resolvedSrc = parsedVideo && parsedVideo.isExternal && parsedVideo.streamUrl ? parsedVideo.streamUrl : backendAssetUrl(normalizedVideo);
      videoElement.preload = "metadata";
      videoElement.src = resolvedSrc;

      const storyResilience =
        window.LinguaAudio && typeof window.LinguaAudio.attachVideoResilience === "function" && stageEl
          ? window.LinguaAudio.attachVideoResilience(videoElement, stageEl, {
              slowThresholdMs: 5000,
              getRetrySrc: () => resolvedSrc,
              getTtsText: () => {
                const lines = Array.from(document.querySelectorAll(".story-sentence .story-chinese, .sentence-chinese"))
                  .map((el) => String(el.textContent || "").trim())
                  .filter(Boolean);
                return lines.length ? lines.slice(0, 8).join("。") : String(chineseTitle || title || "").trim();
              },
              fallbackNote: "Story Hanzi, Pinyin, English, and Myanmar text below remain fully readable while video loads.",
              secondaryActionLabel: "📖 Read Story Text",
              onSecondaryAction: () => {
                const target = document.getElementById("storyContent") || document.querySelector(".story-container");
                if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
              }
            })
          : null;

      videoElement.onloadedmetadata = () => {
        if (storyResilience) storyResilience.clear();
        if (videoCard) {
          const banner = videoCard.querySelector("#lessonVideoStatusBanner");
          if (banner) banner.remove();
        }
      };
      videoElement.onplay = hideCoverOverlay;
      videoElement.onplaying = () => {
        hideCoverOverlay();
        if (storyResilience) storyResilience.clear();
      };
      videoElement.onerror = () => {
        if (window.LinguaBackend && typeof window.LinguaBackend.tryNextMediaFallback === "function") {
          if (window.LinguaBackend.tryNextMediaFallback(videoElement, normalizedVideo)) {
            return;
          }
        }
        hideCoverOverlay();
        const mediaErrCode = videoElement.error && videoElement.error.code;
        const reasonHint =
          mediaErrCode === 3
            ? "The video codec could not be decoded by this browser. Re-export as H.264/AAC MP4."
            : mediaErrCode === 4
            ? "The video file could not be loaded on this connection."
            : "Network issue or hosted video link is unreachable right now.";
        if (storyResilience) {
          storyResilience.setError(`Video unavailable right now. ${reasonHint}`);
        }
        showVideoStatus(
          `Video file could not be loaded (${normalizedVideo}). ${reasonHint}`,
          true
        );
      };

      if (coverEl) {
        const startVideoPlayback = () => {
          hideCoverOverlay();
          videoElement._lpUserInitiatedPlay = true;
          if (storyResilience && videoElement.readyState < 2) {
            storyResilience.setLoading();
          }
          try {
            videoElement.focus({ preventScroll: true });
          } catch (_) {}
          videoElement.play().catch(() => {});
        };
        coverEl.onclick = startVideoPlayback;
        coverEl.onkeydown = (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            startVideoPlayback();
          }
        };
      }

      try {
        videoElement.load();
      } catch (e) {}
    } else {
      videoElement.hidden = false;
      videoElement.style.display = "";
      if (coverEl) {
        coverEl.onclick = null;
        coverEl.onkeydown = null;
      }
      showCoverOverlay();
      videoElement.removeAttribute("src");
      try {
        videoElement.load();
      } catch (e) {}
      showVideoStatus("No video is configured for this story yet.", false);
    }

  }


  const storyFsBtn = document.getElementById("btnStoryVideoFullscreen");
  if (storyFsBtn) {
    storyFsBtn.hidden = !normalizedVideo;
    storyFsBtn.setAttribute("data-lp-video-target", isEmbedVideo ? "#lessonVideoEmbed" : "#lessonVideo");
    storyFsBtn.setAttribute("data-lp-video-title", title || chineseTitle || "Story Video");
  }

  if (videoTitle) {

    videoTitle.textContent =
      title ||
      "Chinese Story";

  }

  /*
    Full Story Audio Player
  */
  const fullStoryBtn =
    document.getElementById("fullStoryAudioBtn");

  if (fullStoryBtn) {
    const lessonId =
      getValue(lesson, "id", "ID", "lessonId") || "lesson-01";

    const fullAudioPath =
      getValue(lesson, "fullAudio", "FullAudio") ||
      (lessonId === "lesson-02"
        ? "assets/audio/lesson-02-full.mp3"
        : lessonId === "lesson-01"
        ? "assets/audio/story-01.mp3"
        : "");

    const activeStorySentences = Array.isArray(storyRows)
      ? storyRows.map((r) => getValue(r, "chinese", "Chinese")).filter(Boolean).join(" ")
      : "";
    const fullStoryText =
      activeStorySentences ||
      getValue(lesson, "chineseTitle", "ChineseTitle", "title") ||
      "Chinese Story";

    fullStoryBtn.onclick = () => {
      playAudio(
        fullAudioPath,
        fullStoryText,
        fullStoryBtn
      );
    };
  }

}


/* =========================================================
   RENDER STORY IMAGES
   ========================================================= */

function renderStoryImages(
  storyRows
) {

  const container =
    document.getElementById(
      "storyImageGrid"
    );


  if (!container) {
    return;
  }


  const rows =
    storyRows.filter(
      row =>
        getValue(
          row,
          "image",
          "Image"
        )
    );


  if (!rows.length) {

    container.innerHTML = `

      <div class="empty-card">

        <h3>
          No story images yet
        </h3>

        <p>
          There are currently no scene images added for this story.
        </p>

      </div>

    `;

    return;

  }


  container.innerHTML =
    rows.map(
      (row, index) => {

        const image =
          backendAssetUrl(
            getValue(
              row,
              "image",
              "Image"
            )
          );


        const chinese =
          getValue(
            row,
            "chinese",
            "Chinese"
          );


        const english =
          getValue(
            row,
            "english",
            "English"
          );


        const fallbackDataUri = getStoryFallbackSvg(chinese, getValue(row, "pinyin", "Pinyin"), english);

        return `
          <article class="story-image-card">
            <img
              src="${escapeHTML(image)}"
              alt="${escapeHTML(
                english || chinese || `Story scene ${index + 1}`
              )}"
              loading="lazy"
              decoding="async"
              data-fallback="${fallbackDataUri}"
              onerror="
                if (window.LinguaBackend && window.LinguaBackend.tryNextMediaFallback && window.LinguaBackend.tryNextMediaFallback(this)) {
                  return;
                }
                if (!this.dataset.step) {
                  this.dataset.step = '1';
                  if (this.src.endsWith('.jpg')) {
                    this.src = this.src.replace(/\\.jpg$/, '.svg');
                    return;
                  } else if (this.src.endsWith('.svg')) {
                    this.src = this.src.replace(/\\.svg$/, '.png');
                    return;
                  }
                }
                if (this.dataset.step === '1') {
                  this.dataset.step = '2';
                  if (this.src.endsWith('.svg')) {
                    this.src = this.src.replace(/\\.svg$/, '.png');
                    return;
                  }
                }
                this.onerror = null;
                this.src = this.dataset.fallback;
              "
            >


            <div class="story-image-content">

              ${
                chinese
                  ? `
                    <h3>
                      ${escapeHTML(chinese)}
                    </h3>
                  `
                  : ""
              }


              ${
                english
                  ? `
                    <p>
                      ${escapeHTML(english)}
                    </p>
                  `
                  : ""
              }

              ${(() => {
                const rawRowAudio = getValue(row, "audio", "Audio", "audioUrl", "audio_url");
                const resolvedRowAudio = rawRowAudio ? backendAssetUrl(rawRowAudio) : "";
                if (resolvedRowAudio) {
                  return `<audio src="${escapeHTML(resolvedRowAudio)}" data-tts-text="${escapeHTML(chinese)}" controls preload="metadata" class="story-line-audio-player" style="height:34px; max-width:100%; margin-top:10px; display:block;" onerror="if(window.LinguaBackend&&window.LinguaBackend.tryNextMediaFallback&&window.LinguaBackend.tryNextMediaFallback(this))return;"></audio>`;
                }
                return `<button
                  type="button"
                  class="audio-button understand-audio"
                  data-audio=""
                  data-text="${escapeHTML(chinese)}"
                  style="margin-top: 10px; font-size: 0.8rem; padding: 5px 12px; min-height: 32px;"
                >
                  ▶ Play Sound
                </button>`;
              })()}

            </div>

          </article>

        `;

      }
    ).join("");

  if (window.LinguaBackend && typeof window.LinguaBackend.hydrateMediaElements === "function") {
    window.LinguaBackend.hydrateMediaElements(container);
  }
  if (window.LinguaAudio && typeof window.LinguaAudio.enhanceInlineAudioPlayers === "function") {
    window.LinguaAudio.enhanceInlineAudioPlayers(container);
  }

  container
    .querySelectorAll(".understand-audio")
    .forEach(button => {
      button.addEventListener("click", (e) => {
        e.stopPropagation();
        playAudio(
          button.dataset.audio,
          button.dataset.text,
          button
        );
      });
    });

}


/* =========================================================
   RENDER STORY READING
   ========================================================= */

function renderStoryReading(
  storyRows
) {

  const container =
    document.getElementById(
      "storyContent"
    );


  if (!container) {
    return;
  }


  if (!storyRows.length) {

    container.innerHTML = `

      <div class="empty-card">

        <h3>
          No story content yet
        </h3>

        <p>
          There are currently no reading lines added for this story.
        </p>

      </div>

    `;

    return;

  }


  container.innerHTML =
    storyRows.map(
      (row, index) => {

        const chinese =
          getValue(
            row,
            "chinese",
            "Chinese"
          );


        const pinyin =
          getValue(
            row,
            "pinyin",
            "Pinyin"
          );


        const english =
          getValue(
            row,
            "english",
            "English"
          );


        const audio =
          getValue(
            row,
            "audio",
            "Audio",
            "audioUrl",
            "audio_url"
          );
        const resolvedLineAudio = audio ? backendAssetUrl(audio) : "";


        return `

          <article class="reading-item">

            <div class="reading-number">
              ${String(index + 1).padStart(2, "0")}
            </div>


            <div class="reading-content">

              <div class="chinese-sentence chinese-kaiti" style="font-family: 'KaiTi', 'STKaiti', '楷体', 'Kaiti SC', 'Ma Shan Zheng', serif;">
                ${escapeHTML(chinese)}
              </div>


              ${
                pinyin
                  ? `
                    <div class="pinyin-sentence">
                      ${escapeHTML(pinyin)}
                    </div>
                  `
                  : ""
              }


              ${
                english
                  ? `
                    <div class="english-sentence">
                      ${escapeHTML(english)}
                    </div>
                  `
                  : ""
              }


              ${
                resolvedLineAudio
                  ? `<audio src="${escapeHTML(resolvedLineAudio)}" data-tts-text="${escapeHTML(chinese)}" controls preload="metadata" class="story-line-audio-player" style="height:36px; max-width:100%; margin-top:8px; display:block;" onerror="if(window.LinguaBackend&&window.LinguaBackend.tryNextMediaFallback&&window.LinguaBackend.tryNextMediaFallback(this))return;"></audio>`
                  : `<button
                      class="audio-button reading-audio"
                      type="button"
                      data-audio=""
                      data-text="${escapeHTML(chinese)}"
                    >
                      ▶ Play
                    </button>`
              }

            </div>

          </article>

        `;

      }
    ).join("");

  if (window.LinguaBackend && typeof window.LinguaBackend.hydrateMediaElements === "function") {
    window.LinguaBackend.hydrateMediaElements(container);
  }
  if (window.LinguaAudio && typeof window.LinguaAudio.enhanceInlineAudioPlayers === "function") {
    window.LinguaAudio.enhanceInlineAudioPlayers(container);
  }

  container
    .querySelectorAll(
      ".reading-audio"
    )
    .forEach(button => {

      button.addEventListener(
        "click",
        () => {

          playAudio(
            button.dataset.audio,
            button.dataset.text,
            button
          );

        }
      );

    });

}


/* =========================================================
   RENDER VOCABULARY
   ========================================================= */

function renderVocabulary(
  vocabularyRows
) {

  const container =
    document.getElementById(
      "vocabularyContent"
    );


  if (!container) {
    return;
  }


  if (!vocabularyRows.length) {

    container.innerHTML = `

      <div class="empty-card">

        <h3>
          No vocabulary yet
        </h3>

        <p>
          There are currently no vocabulary items added for this story.
        </p>

      </div>

    `;

    return;

  }


  container.innerHTML =
    vocabularyRows.map(
      (row, index) => {

        const character =
          getValue(
            row,
            "character",
            "Character",
            "word",
            "Word"
          );


        const pinyin =
          getValue(
            row,
            "pinyin",
            "Pinyin"
          );


        const meaning =
          getValue(
            row,
            "meaning",
            "Meaning"
          );


        const audio =
          getValue(
            row,
            "audio",
            "Audio",
            "audioUrl",
            "audio_url"
          );
        const resolvedVocabAudio = audio ? backendAssetUrl(audio) : "";


        return `

          <article class="vocabulary-card">

            <div class="vocabulary-number">
              ${String(index + 1).padStart(2, "0")}
            </div>


            <div class="vocabulary-character chinese-kaiti" style="font-family: 'KaiTi', 'STKaiti', '楷体', 'Kaiti SC', 'Ma Shan Zheng', serif;">
              ${escapeHTML(character)}
            </div>


            <div class="vocabulary-pinyin">
              ${escapeHTML(pinyin)}
            </div>


            <div class="vocabulary-meaning">
              ${escapeHTML(meaning)}
            </div>


            ${
              resolvedVocabAudio
                ? `<audio src="${escapeHTML(resolvedVocabAudio)}" data-tts-text="${escapeHTML(character)}" controls preload="metadata" class="story-line-audio-player vocabulary-audio-player" style="height:34px; max-width:100%; width:100%; margin-top:8px; display:block;" onerror="if(window.LinguaBackend&&window.LinguaBackend.tryNextMediaFallback&&window.LinguaBackend.tryNextMediaFallback(this))return;"></audio>`
                : `<button
                    class="audio-button vocabulary-audio"
                    type="button"
                    data-audio=""
                    data-text="${escapeHTML(character)}"
                  >
                    ▶ Play
                  </button>`
            }

          </article>

        `;

      }
    ).join("");

  if (window.LinguaBackend && typeof window.LinguaBackend.hydrateMediaElements === "function") {
    window.LinguaBackend.hydrateMediaElements(container);
  }
  if (window.LinguaAudio && typeof window.LinguaAudio.enhanceInlineAudioPlayers === "function") {
    window.LinguaAudio.enhanceInlineAudioPlayers(container);
  }


  container
    .querySelectorAll(
      ".vocabulary-audio"
    )
    .forEach(button => {

      button.addEventListener(
        "click",
        () => {

          playAudio(
            button.dataset.audio,
            button.dataset.text,
            button
          );

        }
      );

    });

}


/* =========================================================
   NORMALIZE ANSWER
   ========================================================= */

function normalizeAnswer(
  value
) {

  return String(
    value ?? ""
  )
    .trim()
    .toLowerCase();

}


/* =========================================================
   RENDER EXERCISES
   ========================================================= */

function renderExercises(
  exerciseRows
) {

  const container =
    document.getElementById(
      "exerciseContent"
    );


  if (!container) {
    return;
  }


  if (!exerciseRows.length) {

    container.innerHTML = `

      <span class="section-label">
        05 · EXERCISES
      </span>

      <h2>
        Check Your Understanding
      </h2>

      <div class="empty-card">

        <h3>
          No Exercises Yet
        </h3>

        <p>
          There are currently no exercises added for this story. You can review the scenes above or finish this story below.
        </p>

      </div>

      <div class="story-complete-review-bar">
        <div class="story-complete-review-copy">
          <strong>Finished this story?</strong>
          <span>Complete the story and share your feedback in a quick review.</span>
        </div>
        <button type="button" class="btn btn-primary" id="btnFinishStoryReview">
          ✓ Finish Lesson &amp; Leave Review
        </button>
      </div>

    `;

    const finishReviewEmptyBtn = document.getElementById("btnFinishStoryReview");
    if (finishReviewEmptyBtn) {
      finishReviewEmptyBtn.addEventListener("click", () => {
        finishStoryLessonAndReview();
      });
    }

    return;

  }


  let html = `

    <span class="section-label">
      05 · EXERCISES
    </span>

    <h2>
      Check Your Understanding
    </h2>

    <p class="exercise-intro">
      Answer the questions below to check
      your understanding of the story.
    </p>

    <div class="exercise-list">

  `;


  const mediaFbGuard = "if(window.LinguaBackend && window.LinguaBackend.tryNextMediaFallback && window.LinguaBackend.tryNextMediaFallback(this, this.getAttribute('data-lp-media-raw') || '')) return;";

  const isStoryTextOnlyExType = (tVal) => {
    const t = String(tVal || "").trim().toLowerCase();
    return (
      t === "listening" ||
      t === "multiple-choice" ||
      t === "shared-text-match" ||
      t === "fill-blank" ||
      t === "pinyin-write" ||
      t === "write-hanzi"
    );
  };

  const extractOptionSlots = (row) => {
    const rowType = normalizeAnswer(getValue(row, "type", "Type")) || "multiple-choice";
    const isTextOnly = isStoryTextOnlyExType(rowType);
    return ["A", "B", "C", "D", "E"]
      .map((letter) => {
        const text = getValue(
          row,
          `option${letter}`,
          `Option${letter}`,
          `Option ${letter}`,
          `option_${letter.toLowerCase()}`
        );
        const image = isTextOnly
          ? ""
          : getValue(
              row,
              `option${letter}Image`,
              `Option${letter}Image`,
              `Option ${letter} Image`,
              `option_${letter.toLowerCase()}_image`
            );
        return {
          letter,
          text: String(text || "").trim(),
          image: String(image || "").trim()
        };
      })
      .filter((slot) => slot.text !== "" || slot.image !== "");
  };

  const normalizeStoryMediaSig = (url) => {
    const s = String(url || "").trim();
    if (!s) return "";
    const file = s.split("?")[0].split("/").pop() || s;
    return file.replace(/-[a-z0-9]{6,10}-[a-z0-9]{4}(?=\.[a-z0-9]+$)/i, "").toLowerCase();
  };

  // Pre-collect shared option banks, strictly partitioning text-only banks from image banks
  const sharedGroupSlots = new Map();
  const effectiveGroupKeyByIndex = new Array(exerciseRows.length).fill("");
  const imgSigAliasToGroupKey = new Map();
  let lastSharedGroupInfo = null;
  exerciseRows.forEach((row, idx) => {
    const t = normalizeAnswer(getValue(row, "type", "Type"));
    if (t === "shared-image-match" || t === "shared-text-match" || t === "listening-shared-image") {
      const rawId = (String(getValue(row, "groupId", "group_id", "GroupId") || (t === "listening-shared-image" ? "listen-part-1" : "default-group")).trim()).toLowerCase();
      const rawSlots = extractOptionSlots(row);
      const slots = t === "shared-text-match" ? rawSlots.map((s) => ({ ...s, image: "" })) : rawSlots;
      const imgSig = t === "shared-text-match" ? "" : slots.map((s) => normalizeStoryMediaSig(s.image)).filter(Boolean).join("|");
      const isTextOnlyBank = t === "shared-text-match" || (t === "shared-image-match" && !imgSig);
      const kindPrefix = t === "listening-shared-image" ? "listen" : isTextOnlyBank ? "text" : "img";
      const rawKey = `${kindPrefix}::${rawId}`;
      let gKey = rawKey;
      if (
        !sharedGroupSlots.has(gKey) &&
        imgSig &&
        lastSharedGroupInfo &&
        lastSharedGroupInfo.type === t &&
        lastSharedGroupInfo.imgSig === imgSig
      ) {
        gKey = lastSharedGroupInfo.gKey;
        imgSigAliasToGroupKey.set(rawKey, gKey);
      } else if (imgSigAliasToGroupKey.has(rawKey)) {
        gKey = imgSigAliasToGroupKey.get(rawKey);
      }
      effectiveGroupKeyByIndex[idx] = gKey;
      const existing = sharedGroupSlots.get(gKey) || [];
      slots.forEach((s) => {
        const found = existing.find((e) => e.letter === s.letter);
        if (!found) {
          existing.push({ ...s });
        } else {
          if (!found.text && s.text) found.text = s.text;
          if (!found.image && s.image && !isTextOnlyBank) found.image = s.image;
        }
      });
      sharedGroupSlots.set(gKey, existing);
      lastSharedGroupInfo = { type: t, gKey, imgSig };
    } else {
      lastSharedGroupInfo = null;
    }
  });

  const renderedSharedGroupHeaders = new Set();

  exerciseRows.forEach(
    (row, index) => {

      const type =
        normalizeAnswer(
          getValue(
            row,
            "type",
            "Type"
          )
        ) || "multiple-choice";

      const isFillBlank =
        type === "fill-blank" ||
        type === "pinyin-write" ||
        type === "write-hanzi";

      const isListening = type === "listening" || type === "listening-shared-image";
      const isSharedMatch =
        type === "shared-image-match" ||
        type === "shared-text-match" ||
        type === "listening-shared-image";
      const groupId = String(getValue(row, "groupId", "group_id", "GroupId") || "").trim();
      const groupTitle = String(getValue(row, "groupTitle", "group_title", "GroupTitle") || "").trim();
      const pinyin = String(getValue(row, "pinyin", "Pinyin", "pinyinHint", "pinyin_hint") || "").trim();

      const question =
        getValue(
          row,
          "question",
          "Question"
        );


      const answer =
        getValue(
          row,
          "answer",
          "Answer",
          "correct",
          "correctAnswer"
        );

      const explanation =
        getValue(
          row,
          "explanation",
          "Explanation"
        );

      const imageUrl =
        getValue(
          row,
          "imageUrl",
          "image_url",
          "ImageUrl",
          "Image URL",
          "questionImage",
          "question_image"
        );

      const videoUrl =
        getValue(
          row,
          "videoUrl",
          "video_url",
          "VideoUrl",
          "video"
        );

      const audioUrl =
        getValue(
          row,
          "audioUrl",
          "audio_url",
          "AudioUrl",
          "audio"
        );

      const audioText =
        getValue(
          row,
          "audioText",
          "audio_text",
          "AudioText",
          "listeningSentence",
          "listening_sentence",
          "audioSentence"
        );

      const gKey = isSharedMatch ? (effectiveGroupKeyByIndex[index] || (groupId || "default-group").toLowerCase()) : "";
      const optionSlots = isSharedMatch
        ? (sharedGroupSlots.get(gKey) || extractOptionSlots(row))
        : extractOptionSlots(row);

      const resolvedImageSrc = imageUrl ? backendAssetUrl(imageUrl) : "";
      const resolvedVideoSrc = videoUrl ? backendAssetUrl(videoUrl) : "";
      const resolvedAudioSrc = audioUrl ? backendAssetUrl(audioUrl) : "";

      if (isSharedMatch && !renderedSharedGroupHeaders.has(gKey)) {
        renderedSharedGroupHeaders.add(gKey);
        const hasSharedImages = optionSlots.some((s) => Boolean(s.image));
        html += `
          <div class="story-shared-bank-card" style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:14px; padding:16px; margin-bottom:14px;">
            <div style="font-weight:700; color:#1e293b; margin-bottom:10px;">
              ${escapeHTML(groupTitle || "Choose the matching option (A–E) for each question below.")}
            </div>
            ${
              optionSlots.length === 0
                ? `<div style="padding:12px; border-radius:10px; background:#fff7ed; border:1px dashed #fdba74; color:#9a3412; font-size:0.88rem;">Shared options (A–E) have not been configured for this group yet.</div>`
                : `<div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(140px, 1fr)); gap:10px;">
                    ${optionSlots
                      .map((slot) => {
                        const imgSrc = slot.image ? backendAssetUrl(slot.image) : "";
                        return `
                          <div style="background:#ffffff; border:1px solid #e2e8f0; border-radius:10px; padding:10px; text-align:${hasSharedImages ? "center" : "left"};">
                            ${
                              imgSrc
                                ? `<img src="${escapeHTML(imgSrc)}" data-lp-media-raw="${escapeHTML(slot.image || "")}" alt="Option ${escapeHTML(slot.letter)}" loading="lazy" style="display:block; width:100%; max-height:110px; object-fit:cover; border-radius:8px; margin-bottom:6px;" onerror="${mediaFbGuard} this.style.display='none';" />`
                                : ""
                            }
                            <div style="font-size:0.9rem; color:#1e293b;"><strong>${escapeHTML(slot.letter)}.</strong> ${escapeHTML(slot.text || slot.letter)}</div>
                          </div>
                        `;
                      })
                      .join("")}
                  </div>`
            }
          </div>
        `;
      }

      html += `

        <article
          class="exercise-item"
          data-type="${escapeHTML(type)}"
          data-answer="${escapeHTML(answer)}"
          data-explanation="${escapeHTML(explanation)}"
          data-audio-text="${escapeHTML(isListening ? audioText : "")}"
        >

          <div class="exercise-number">
            ${String(index + 1).padStart(2, "0")}
          </div>


          <div class="exercise-body">

            ${
              pinyin
                ? `<div style="font-size:0.86rem; font-weight:600; color:#ea580c; margin-bottom:4px;">Pinyin: ${escapeHTML(pinyin)}</div>`
                : ""
            }

            <h3>
              ${escapeHTML(question || (resolvedVideoSrc ? "Watch the video and answer the question." : resolvedAudioSrc || audioText ? "Listen and choose the correct answer." : ""))}
            </h3>

      `;

      if (resolvedImageSrc) {
        html += `
            <div class="exercise-image-wrap" style="margin:10px 0 12px; border-radius:12px; overflow:hidden; background:#f8fafc; border:1px solid #e2e8f0; max-width:460px;">
              <img
                src="${escapeHTML(resolvedImageSrc)}"
                data-lp-media-raw="${escapeHTML(imageUrl)}"
                alt="Question ${index + 1} picture"
                referrerPolicy="no-referrer"
                style="display:block; width:100%; max-height:260px; object-fit:cover;"
                onerror="${mediaFbGuard} this.style.display='none';"
              />
            </div>
        `;
      }

      if (videoUrl) {
        const parsedExVid =
          window.LinguaBackend && typeof window.LinguaBackend.parseExternalVideoSource === "function"
            ? window.LinguaBackend.parseExternalVideoSource(videoUrl)
            : { isEmbed: false, isExternal: false, streamUrl: "", embedUrl: "" };
        if (parsedExVid && parsedExVid.isEmbed && parsedExVid.embedUrl) {
          html += `
            <div class="exercise-video-wrap" style="margin:10px 0 12px; border-radius:12px; overflow:hidden; background:#0f172a; border:1px solid #e2e8f0;">
              <iframe
                src="${escapeHTML(parsedExVid.embedUrl)}"
                title="Story Exercise Video"
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
                allowfullscreen
                loading="lazy"
                referrerpolicy="strict-origin-when-cross-origin"
                data-fs-title="Story Exercise Video"
                style="display:block; width:100%; aspect-ratio:16/9; max-height:360px; border:0; background:#000000;"
              ></iframe>
              <div class="lp-video-fs-inline-bar">
                <button type="button" class="lp-video-fs-inline-btn" data-lp-video-fs data-lp-video-title="Story Exercise Video" aria-label="View Exercise Video Fullscreen">⛶ Fullscreen</button>
              </div>
            </div>
          `;
        } else {
          const finalExVidSrc = parsedExVid && parsedExVid.isExternal && parsedExVid.streamUrl ? parsedExVid.streamUrl : resolvedVideoSrc;
          html += `
            <div class="exercise-video-wrap" style="margin:10px 0 12px; border-radius:12px; overflow:hidden; background:#0f172a; border:1px solid #e2e8f0;">
              <video
                src="${escapeHTML(finalExVidSrc)}"
                data-lp-media-raw="${escapeHTML(videoUrl)}"
                controls
                playsinline
                preload="none"
                data-fs-title="Story Exercise Video"
                style="display:block; width:100%; max-height:360px; background:#0f172a;"
                onerror="${mediaFbGuard}"
              ></video>
              <div class="lp-video-fs-inline-bar">
                <button type="button" class="lp-video-fs-inline-btn" data-lp-video-fs data-lp-video-title="Story Exercise Video" aria-label="View Exercise Video Fullscreen">⛶ Fullscreen</button>
              </div>
            </div>
          `;
        }
      }

      if (resolvedAudioSrc || audioText) {
        html += `
            <div class="exercise-audio-wrap" style="display:flex; flex-wrap:wrap; align-items:center; gap:8px; margin:8px 0 12px;">
              ${
                resolvedAudioSrc
                  ? `<audio src="${escapeHTML(resolvedAudioSrc)}" data-tts-text="${escapeHTML(audioText || "")}" controls preload="metadata" style="height:36px; max-width:100%;" onerror="${mediaFbGuard}"></audio>`
                  : audioText
                  ? `<button type="button" class="btn btn-secondary story-ex-speak-btn" data-speak-text="${escapeHTML(audioText)}" style="padding:6px 12px; font-size:0.85rem;">🔊 Listen</button>`
                  : ""
              }
            </div>
        `;
      }


      if (isFillBlank) {
        html += `
          <div style="display:flex; flex-wrap:wrap; gap:8px; align-items:center; margin:10px 0 6px;">
            <input
              type="text"
              class="story-fill-input"
              placeholder="Type your Chinese answer..."
              autocomplete="off"
              style="flex:1; min-width:180px; padding:10px 14px; border:1.5px solid #cbd5e1; border-radius:10px; font-size:1rem;"
            />
            <button type="button" class="btn btn-primary story-fill-submit-btn" style="padding:10px 16px;">
              ✓ Check Answer
            </button>
          </div>
        `;
      } else if (optionSlots.length > 0) {

        html += `
          <div class="exercise-options">
        `;


        optionSlots.forEach(
          slot => {
            const imgSrc = !isSharedMatch && !isStoryTextOnlyExType(type) && slot.image ? backendAssetUrl(slot.image) : "";
            const valText = slot.text || slot.letter;
            const btnLabel = isSharedMatch
              ? `<strong>${escapeHTML(slot.letter)}</strong>`
              : `${slot.image || isListening ? `<strong>${escapeHTML(slot.letter)}.</strong> ` : ""}${escapeHTML(slot.text || slot.letter)}`;
            html += `

              <button
                type="button"
                class="exercise-option"
                data-value="${escapeHTML(valText)}"
                data-letter="${escapeHTML(slot.letter)}"
              >
                ${
                  imgSrc
                    ? `<img src="${escapeHTML(imgSrc)}" data-lp-media-raw="${escapeHTML(slot.image || "")}" alt="Option ${escapeHTML(slot.letter)}" loading="lazy" style="display:block; width:100%; max-height:130px; object-fit:cover; border-radius:8px; margin-bottom:6px;" onerror="${mediaFbGuard} this.style.display='none';" />`
                    : ""
                }
                <span>${btnLabel}</span>
              </button>

            `;

          }
        );


        html += `
          </div>
        `;

      } else {
        html += `
          <div style="padding:12px 14px; border-radius:10px; background:#fff7ed; border:1px dashed #fdba74; color:#9a3412; font-size:0.88rem; margin:8px 0;">
            Options have not been configured for this question yet.
          </div>
        `;
      }


      html += `

            <div
              class="exercise-feedback"
              aria-live="polite"
            ></div>

          </div>

        </article>

      `;

    }
  );


  html += `
    </div>
    <div class="story-complete-review-bar">
      <div class="story-complete-review-copy">
        <strong>Finished this lesson?</strong>
        <span>Complete the story and share your feedback in a quick review.</span>
      </div>
      <button type="button" class="btn btn-primary" id="btnFinishStoryReview">
        ✓ Finish Lesson &amp; Leave Review
      </button>
    </div>
  `;


  container.innerHTML =
    html;

  if (window.LinguaBackend && typeof window.LinguaBackend.hydrateMediaElements === "function") {
    window.LinguaBackend.hydrateMediaElements(container);
  }

  const finishReviewBtn = document.getElementById("btnFinishStoryReview");
  if (finishReviewBtn) {
    finishReviewBtn.addEventListener("click", () => {
      finishStoryLessonAndReview();
    });
  }

  initializeExercises();

}


/* =========================================================
   EXERCISE INTERACTION
   ========================================================= */

function initializeExercises() {

  const exercises =
    document.querySelectorAll(
      ".exercise-item"
    );


  exercises.forEach(
    exercise => {

      const rawAnswer = String(exercise.dataset.answer || "").trim();
      const answer =
        normalizeAnswer(
          rawAnswer
        );


      const options =
        exercise.querySelectorAll(
          ".exercise-option"
        );


      const feedback =
        exercise.querySelector(
          ".exercise-feedback"
        );


      const speakBtns = exercise.querySelectorAll(".story-ex-speak-btn");
      speakBtns.forEach(btn => {
        btn.addEventListener("click", () => {
          const txt = btn.dataset.speakText || "";
          if (txt) speakText(txt, btn);
        });
      });

      if (window.LinguaAudio && typeof window.LinguaAudio.enhanceInlineAudioPlayers === "function") {
        window.LinguaAudio.enhanceInlineAudioPlayers(exercise);
      }

      const explanation = String(exercise.dataset.explanation || "").trim();
      const audioTranscript = String(exercise.dataset.audioText || "").trim();

      const formatFeedbackText = (prefix) => {
        const parts = [prefix];
        if (audioTranscript) parts.push(`Sentence: ${audioTranscript}`);
        if (explanation) parts.push(explanation);
        return parts.join(" — ");
      };

      // Handle fill-in-the-blank submission
      const fillInput = exercise.querySelector(".story-fill-input");
      const fillSubmitBtn = exercise.querySelector(".story-fill-submit-btn");
      if (fillInput && fillSubmitBtn) {
        const submitFill = () => {
          const userClean = String(fillInput.value || "").replace(/\s+/g, "").trim();
          if (!userClean) {
            fillInput.focus();
            return;
          }
          const accepted = rawAnswer
            .split(/[/|;、]+/)
            .map((s) => s.replace(/\s+/g, "").trim().toLowerCase())
            .filter(Boolean);
          const isCorrect = accepted.includes(userClean.toLowerCase());
          playFeedbackSound(isCorrect);
          if (feedback) {
            if (isCorrect) {
              feedback.textContent = formatFeedbackText("✓ Correct!");
              feedback.className = "exercise-feedback correct-feedback";
              fillInput.style.borderColor = "#16a34a";
              checkAllExercisesCompleted();
            } else {
              feedback.textContent = `Not quite. Try again.`;
              feedback.className = "exercise-feedback incorrect-feedback";
              fillInput.style.borderColor = "#dc2626";
            }
          }
        };
        fillSubmitBtn.addEventListener("click", submitFill);
        fillInput.addEventListener("keydown", (e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            submitFill();
          }
        });
      }

      options.forEach(
        option => {

          option.addEventListener(
            "click",
            () => {

              options.forEach(
                button => {

                  button.classList.remove(
                    "correct",
                    "incorrect"
                  );

                }
              );


              const selected =
                normalizeAnswer(
                  option.dataset.value
                );

              const selectedLetter =
                normalizeAnswer(
                  option.dataset.letter
                );


              const isCorrect =
                selected === answer || (selectedLetter && selectedLetter === answer);


              option.classList.add(
                isCorrect
                  ? "correct"
                  : "incorrect"
              );

              playFeedbackSound(isCorrect);

              const chineseMatch = (option.dataset.value || "").match(/[\u4e00-\u9fa5]+/);
              if (chineseMatch) {
                speakText(chineseMatch[0]);
              }

              if (feedback) {

                if (isCorrect) {

                  feedback.textContent = formatFeedbackText("✓ Correct!");

                  feedback.className =
                    "exercise-feedback correct-feedback";

                  checkAllExercisesCompleted();

                } else {

                  feedback.textContent =
                    "Not quite. Try again.";

                  feedback.className =
                    "exercise-feedback incorrect-feedback";

                }

              }

            }
          );

        }
      );

    }
  );

}


/* =========================================================
   UPDATE LESSON NAVIGATION
   ========================================================= */

function updateLessonNavigation(
  story,
  vocabulary,
  exercises
) {

  const storyLink =
    document.querySelector(
      '.lesson-navigation a[href="#reading"]'
    );


  const vocabularyLink =
    document.querySelector(
      '.lesson-navigation a[href="#vocabulary"]'
    );


  const exerciseLink =
    document.querySelector(
      '.lesson-navigation a[href="#exercises"]'
    );


  if (storyLink) {

    storyLink.textContent =
      `03 Story (${story.length})`;

  }


  if (vocabularyLink) {

    vocabularyLink.textContent =
      `04 Vocabulary (${vocabulary.length})`;

  }


  if (exerciseLink) {

    exerciseLink.textContent =
      `05 Exercises (${exercises.length})`;

  }

}


/* =========================================================
   GET LESSON ID FROM URL
   ========================================================= */

function getLessonId() {
  try {
    const params = new URLSearchParams(window.location.search);
    const id =
      params.get("id") ||
      params.get("lesson") ||
      params.get("lessonId") ||
      params.get("story") ||
      params.get("storyId");
    if (id && String(id).trim() !== "") {
      return String(id).trim();
    }
  } catch (e) {
    console.warn("Could not read URL parameters:", e);
  }
  return "lesson-01";
}


/* =========================================================
   LOAD STORY DATA
   ========================================================= */

async function loadStoryLesson() {
  if (!document.getElementById("storyContent")) return;
  try {
    const lessonId = getLessonId();

    let workbook = null;
    let lessons = [];
    let allStoryRows = [];
    let allVocabularyRows = [];
    let allExerciseRows = [];
    let loaded = false;

    // Strategy 1: Shared Excel Content Store (Newest of GitHub Excel, Cloudflare D1, and recent local save)
    if (window.LinguaContentStore && typeof window.LinguaContentStore.loadStoriesWorkbook === "function") {
      try {
        const storeRes = await window.LinguaContentStore.loadStoriesWorkbook();
        const src = String(storeRes?.source || "");
        const validSource =
          window.LinguaContentStore && typeof window.LinguaContentStore.isValidContentSource === "function"
            ? window.LinguaContentStore.isValidContentSource(src)
            : src.indexOf("cloudflare-d1") === 0 || ["local-draft", "xlsx", "json", "excel-ahead", "excel"].includes(src);
        if (storeRes && storeRes.sheets && validSource) {
          lessons = Array.isArray(storeRes.sheets["Lessons"]) ? storeRes.sheets["Lessons"] : [];
          allStoryRows = Array.isArray(storeRes.sheets["Story"]) ? storeRes.sheets["Story"] : [];
          allVocabularyRows = Array.isArray(storeRes.sheets["Vocabulary"]) ? storeRes.sheets["Vocabulary"] : [];
          allExerciseRows = Array.isArray(storeRes.sheets["Exercises"]) ? storeRes.sheets["Exercises"] : [];
          loaded = true;
        }
      } catch (storeErr) {
        console.warn("Content store fallback note for story:", storeErr);
      }
    }

    // Strategy 2: Direct Excel parsing if XLSX is available in the browser
    if (!loaded && typeof XLSX !== "undefined") {
      try {
        const response = await fetch(EXCEL_FILE, { cache: "no-cache" });
        if (response.ok) {
          const arrayBuffer = await response.arrayBuffer();
          workbook = XLSX.read(arrayBuffer, { type: "array" });

          if (workbook && workbook.SheetNames) {
            lessons = readSheet(workbook, "Lessons");
            allStoryRows = readSheet(workbook, "Story");
            allVocabularyRows = readSheet(workbook, "Vocabulary");
            allExerciseRows = readSheet(workbook, "Exercises");
            if (lessons.length > 0 || allStoryRows.length > 0) {
              loaded = true;
            }
          }
        }
      } catch (excelErr) {
        console.warn("Client-side story Excel parsing note:", excelErr);
      }
    }

    // Strategy 3: Static JSON file data/stories.json
    if (!loaded) {
      try {
        const jsonResponse = await fetch("data/stories.json", { cache: "no-cache" });
        const jsonCt = jsonResponse && jsonResponse.headers ? String(jsonResponse.headers.get("content-type") || "") : "";
        if (jsonResponse.ok && !/text\/html/i.test(jsonCt)) {
          const jsonData = await jsonResponse.json();
          if (jsonData.sheets) {
            lessons = jsonData.sheets["Lessons"] || [];
            allStoryRows = jsonData.sheets["Story"] || [];
            allVocabularyRows = jsonData.sheets["Vocabulary"] || [];
            allExerciseRows = jsonData.sheets["Exercises"] || [];
            if (lessons.length > 0 || allStoryRows.length > 0) {
              loaded = true;
            }
          }
        }
      } catch (jsonErr) {
        console.warn("Static JSON fallback note for story:", jsonErr);
      }
    }

    // Strategy 4: Embedded fallback dataset directly matching data/lessons.xlsx
    if (!loaded) {
      console.info("Using embedded story lesson dataset.");
      lessons = [
        {
          id: "lesson-01",
          title: "Xiaoming's Day",
          chineseTitle: "小明的一天",
          pinyin: "Xiǎomíng de yì tiān",
          meaning: "Xiaoming's Day",
          level: "Beginner",
          description: "Learn Chinese through a simple story.",
          video: "assets/video/story-01-mx1f0puh-re52.mp4",
          poster: "assets/images/story-01-cover-mx1lzo87-kjr0.jpg"
        },
        {
          id: "lesson-02",
          title: "Xiaoming Buys Fruit",
          chineseTitle: "小明买水果",
          pinyin: "Xiǎomíng mǎi shuǐguǒ",
          meaning: "Xiaoming Buys Fruit",
          level: "Beginner",
          description: "Follow Xiaoming to the lively fruit market as he buys fresh sweet apples.",
          video: "assets/video/story-02-mx1m2kuq-974q.mp4",
          poster: "assets/images/story-02-cover-mx1m2p1a-t0gs.jpg"
        },
        {
          id: "lesson-03",
          title: "Xiao Ming Takes a Taxi",
          chineseTitle: "小明坐出租车",
          pinyin: "Xiǎomíng zuò chūzūchē",
          meaning: "Xiao Ming Takes a Taxi",
          level: "Beginner",
          description: "Learn practical travel vocabulary, giving directions in Mandarin, and politely asking a taxi driver where to stop.",
          video: "",
          poster: "",
          showInStoryPage: false
        }
      ];
      allStoryRows = [
        { lessonId: "lesson-01", order: 1, chinese: "早上好！", pinyin: "Zǎoshang hǎo!", english: "Good morning!", image: "assets/images/s01-01-mx1lzwyi-d8nu.jpg", audio: "assets/audio/story-01.mp3" },
        { lessonId: "lesson-01", order: 2, chinese: "小明起床了。", pinyin: "Xiǎomíng qǐchuáng le.", english: "Xiaoming gets up.", image: "assets/images/s01-02-mx1m06vq-m9lc.jpg", audio: "assets/audio/story-02.mp3" },
        { lessonId: "lesson-01", order: 3, chinese: "他吃早饭。", pinyin: "Tā chī zǎofàn.", english: "He eats breakfast.", image: "assets/images/s01-03-mx1m0c6e-0tgd.jpg", audio: "assets/audio/story-03.mp3" },
        { lessonId: "lesson-01", order: 4, chinese: "然后，他去学校。", pinyin: "Ránhòu, tā qù xuéxiào.", english: "Then, he goes to school.", image: "assets/images/s01-04-mx1m0ms7-5qxh.jpg", audio: "assets/audio/story-04.mp3" },
        { lessonId: "lesson-01", order: 5, chinese: "他很开心。", pinyin: "Tā hěn kāixīn.", english: "He is very happy.", image: "assets/images/s01-05-mx1m0s0a-irca.jpg", audio: "assets/audio/story-05.mp3" },

        { lessonId: "lesson-02", order: 1, chinese: "今天天气真好！", pinyin: "Jīntiān tiānqì zhēn hǎo!", english: "The weather is really nice today!", image: "assets/images/s02-01-mx1m2tje-3iti.jpg", audio: "assets/audio/story2-01.mp3" },
        { lessonId: "lesson-02", order: 2, chinese: "小明去水果市场。", pinyin: "Xiǎomíng qù shuǐguǒ shìchǎng.", english: "Xiaoming goes to the fruit market.", image: "assets/images/s02-02-mx1m2z9u-9lnj.jpg", audio: "assets/audio/story2-02.mp3" },
        { lessonId: "lesson-02", order: 3, chinese: "市场里有很多新鲜的红苹果。", pinyin: "Shìchǎng lǐ yǒu hěn duō xīnxiān de hóng píngguǒ.", english: "There are many fresh red apples in the market.", image: "assets/images/s02-03-mx1m34d0-aqkk.jpg", audio: "assets/audio/story2-03.mp3" },
        { lessonId: "lesson-02", order: 4, chinese: "他买了三个大苹果。", pinyin: "Tā mǎi le sān gè dà píngguǒ.", english: "He bought three big apples.", image: "assets/images/s02-04-mx1m38tb-exdx.jpg", audio: "assets/audio/story2-04.mp3" },
        { lessonId: "lesson-02", order: 5, chinese: "苹果又甜又好吃，他真开心！", pinyin: "Píngguǒ yòu tián yòu hǎochī, tā zhēn kāixīn!", english: "The apples are sweet and delicious, he is really happy!", image: "assets/images/s02-05-mx1m3ej3-n5rh.jpg", audio: "assets/audio/story2-05.mp3" },

        { lessonId: "lesson-03", order: 1, chinese: "今天小明要去火车站，他在路边等出租车。", pinyin: "Jīntiān Xiǎomíng yào qù huǒchēzhàn, tā zài lùbiān děng chūzūchē.", english: "Today Xiao Ming is going to the train station, so he waits for a taxi by the roadside.", image: "", audio: "" },
        { lessonId: "lesson-03", order: 2, chinese: "出租车停下来了，小明上车后对司机说：“师傅，我去火车站。”", pinyin: "Chūzūchē tíng xiàlái le, Xiǎomíng shàngchē hòu duì sījī shuō: “Shīfu, wǒ qù huǒchēzhàn.”", english: "The taxi stops; after getting in, Xiao Ming says to the driver: \"Driver, I am going to the train station.\"", image: "", audio: "" },
        { lessonId: "lesson-03", order: 3, chinese: "司机问他怎么走，小明说：“先一直往前走，然后在红绿灯那里左转。”", pinyin: "Sījī wèn tā zěnme zǒu, Xiǎomíng shuō: “Xiān yìzhí wǎng qián zǒu, ránhòu zài hónglǜdēng nàlǐ zuǒzhuǎn.”", english: "The driver asks how to go, and Xiao Ming says: \"Go straight ahead first, then turn left at the traffic light.\"", image: "", audio: "" },
        { lessonId: "lesson-03", order: 4, chinese: "过了路口以后，小明告诉司机：“前面那条街请右转。”", pinyin: "Guò le lùkǒu yǐhòu, Xiǎomíng gàosu sījī: “Qiánmiàn nà tiáo jiē qǐng yòuzhuǎn.”", english: "After passing the intersection, Xiao Ming tells the driver: \"Please turn right on the street ahead.\"", image: "", audio: "" },
        { lessonId: "lesson-03", order: 5, chinese: "快到火车站时，小明礼貌地说：“师傅，麻烦您就在前面路口停一下。”", pinyin: "Kuài dào huǒchēzhàn shí, Xiǎomíng lǐmào de shuō: “Shīfu, máfan nín jiù zài qiánmiàn lùkǒu tíng yíxià.”", english: "When almost at the train station, Xiao Ming says politely: \"Driver, could you please stop right at the intersection ahead?\"", image: "", audio: "" },
        { lessonId: "lesson-03", order: 6, chinese: "车停稳后，小明付了车费，笑着对司机说：“谢谢师傅，再见！”", pinyin: "Chē tíngwěn hòu, Xiǎomíng fù le chēfèi, xiào zhe duì sījī shuō: “Xièxie shīfu, zàijiàn!”", english: "After the taxi stops safely, Xiao Ming pays the fare and smiles at the driver: \"Thank you, driver, goodbye!\"", image: "", audio: "" }
      ];
      allVocabularyRows = [
        { lessonId: "lesson-01", order: 1, character: "早上", pinyin: "zǎoshang", meaning: "morning", audio: "assets/audio/zaoshang.mp3" },
        { lessonId: "lesson-01", order: 2, character: "起床", pinyin: "qǐchuáng", meaning: "get up", audio: "assets/audio/qichuang.mp3" },
        { lessonId: "lesson-01", order: 3, character: "学校", pinyin: "xuéxiào", meaning: "school", audio: "assets/audio/xuexiao.mp3" },
        { lessonId: "lesson-01", order: 4, character: "开心", pinyin: "kāixīn", meaning: "happy", audio: "assets/audio/kaixin.mp3" },

        { lessonId: "lesson-02", order: 1, character: "水果", pinyin: "shuǐguǒ", meaning: "fruit", audio: "assets/audio/shuiguo.mp3" },
        { lessonId: "lesson-02", order: 2, character: "市场", pinyin: "shìchǎng", meaning: "market", audio: "assets/audio/shichang.mp3" },
        { lessonId: "lesson-02", order: 3, character: "苹果", pinyin: "píngguǒ", meaning: "apple", audio: "assets/audio/pingguo.mp3" },
        { lessonId: "lesson-02", order: 4, character: "新鲜", pinyin: "xīnxiān", meaning: "fresh", audio: "assets/audio/xinxian.mp3" },

        { lessonId: "lesson-03", order: 1, character: "出租车", pinyin: "chūzūchē", meaning: "taxi", audio: "" },
        { lessonId: "lesson-03", order: 2, character: "师傅", pinyin: "shīfu", meaning: "driver (polite form of address)", audio: "" },
        { lessonId: "lesson-03", order: 3, character: "火车站", pinyin: "huǒchēzhàn", meaning: "train station", audio: "" },
        { lessonId: "lesson-03", order: 4, character: "一直往前走", pinyin: "yìzhí wǎng qián zǒu", meaning: "go straight ahead", audio: "" },
        { lessonId: "lesson-03", order: 5, character: "红绿灯", pinyin: "hónglǜdēng", meaning: "traffic light", audio: "" },
        { lessonId: "lesson-03", order: 6, character: "左转", pinyin: "zuǒzhuǎn", meaning: "turn left", audio: "" },
        { lessonId: "lesson-03", order: 7, character: "右转", pinyin: "yòuzhuǎn", meaning: "turn right", audio: "" },
        { lessonId: "lesson-03", order: 8, character: "路口", pinyin: "lùkǒu", meaning: "intersection", audio: "" },
        { lessonId: "lesson-03", order: 9, character: "麻烦您", pinyin: "máfan nín", meaning: "excuse me / may I trouble you", audio: "" },
        { lessonId: "lesson-03", order: 10, character: "停一下", pinyin: "tíng yíxià", meaning: "stop for a moment / pull over", audio: "" }
      ];
      allExerciseRows = [
        { lessonId: "lesson-01", order: 1, type: "multiple-choice", question: "Where does Xiaoming go?", optionA: "家 — Home", optionB: "学校 — School", optionC: "商店 — Shop", answer: "学校 — School" },

        { lessonId: "lesson-02", order: 1, type: "multiple-choice", question: "Where does Xiaoming go today?", optionA: "水果市场 — Fruit market", optionB: "学校 — School", optionC: "电影院 — Cinema", answer: "水果市场 — Fruit market" },
        { lessonId: "lesson-02", order: 2, type: "multiple-choice", question: "What fruit did Xiaoming buy?", optionA: "苹果 — Apples", optionB: "香蕉 — Bananas", optionC: "西瓜 — Watermelon", answer: "苹果 — Apples" },
        { lessonId: "lesson-02", order: 3, type: "multiple-choice", question: "How do the apples taste?", optionA: "又甜又好吃 — Sweet and delicious", optionB: "很酸 — Very sour", optionC: "不新鲜 — Not fresh", answer: "又甜又好吃 — Sweet and delicious" },

        { lessonId: "lesson-03", order: 1, type: "multiple-choice", question: "Where does Xiao Ming want to go by taxi?", optionA: "火车站 — Train station", optionB: "水果市场 — Fruit market", optionC: "学校 — School", answer: "火车站 — Train station", explanation: "小明对司机说：“师傅，我去火车站。” (Xiao Ming tells the driver he is going to the train station.)" },
        { lessonId: "lesson-03", order: 2, type: "multiple-choice", question: "How does Xiao Ming politely address the taxi driver?", optionA: "先生 — Mister", optionB: "师傅 — Shīfu (Driver)", optionC: "同学 — Classmate", answer: "师傅 — Shīfu (Driver)", explanation: "师傅 (shīfu) is the natural, polite way to address a taxi driver in Mandarin." },
        { lessonId: "lesson-03", order: 3, type: "multiple-choice", question: "What does Xiao Ming tell the driver to do at the traffic light (红绿灯)?", optionA: "左转 — Turn left", optionB: "右转 — Turn right", optionC: "停一下 — Stop", answer: "左转 — Turn left", explanation: "先一直往前走，然后在红绿灯那里左转 means go straight ahead first, then turn left at the traffic light." },
        { lessonId: "lesson-03", order: 4, type: "multiple-choice", question: "After passing the intersection (路口), which direction should the taxi turn on the street ahead?", optionA: "左转 — Turn left", optionB: "一直往前走 — Keep going straight", optionC: "右转 — Turn right", answer: "右转 — Turn right", explanation: "前面那条街请右转 means \"Please turn right on the street ahead.\"" },
        { lessonId: "lesson-03", order: 5, type: "multiple-choice", question: "How does Xiao Ming politely ask the driver to stop at the intersection ahead?", optionA: "现在停！— Stop right now!", optionB: "麻烦您就在前面路口停一下 — Could you please stop at the intersection ahead?", optionC: "一直往前走 — Go straight ahead", answer: "麻烦您就在前面路口停一下 — Could you please stop at the intersection ahead?", explanation: "Using 麻烦您 (máfan nín) with 停一下 (tíng yíxià) is a polite way to ask a driver where to pull over." }
      ];
      loaded = true;
    }

    cachedStoryWorkbook = {
      loaded: true,
      lessons,
      allStoryRows,
      allVocabularyRows,
      allExerciseRows
    };

    const currentLessonId = renderActiveStoryById(lessonId);

    console.log("Story lesson loaded successfully:", {
      lessonId: currentLessonId,
      lesson: currentLoadedLesson,
      storyCount: sortByOrder(filterByLesson(allStoryRows, currentLessonId)).length,
      vocabularyCount: sortByOrder(filterByLesson(allVocabularyRows, currentLessonId)).length,
      exerciseCount: sortByOrder(filterByLesson(allExerciseRows, currentLessonId)).length
    });

  } catch (error) {
    console.error("Story lesson loading error:", error);
    showPageError(error);
  }
}

function isStoryVisibleForStudents(story) {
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

function renderActiveStoryById(lessonId) {
  const rawLessons = cachedStoryWorkbook.lessons || [];
  const lessons = rawLessons.filter(isStoryVisibleForStudents);
  const allStoryRows = cachedStoryWorkbook.allStoryRows || [];
  const allVocabularyRows = cachedStoryWorkbook.allVocabularyRows || [];
  const allExerciseRows = cachedStoryWorkbook.allExerciseRows || [];

  if (!lessons.length) {
    currentLoadedLessonId = "";
    currentLoadedLesson = null;
    currentLoadedAllLessons = [];

    const titleEl = document.getElementById("storyTitle");
    const pinyinEl = document.getElementById("storyPinyin");
    const meaningEl = document.getElementById("storyMeaning");
    const descEl = document.getElementById("storyDescription");
    if (titleEl) titleEl.textContent = "Chinese Stories";
    if (pinyinEl) pinyinEl.textContent = "";
    if (meaningEl) meaningEl.textContent = "";
    if (descEl) descEl.textContent = "No published stories are currently available.";
    document.title = "JiedeEdu | Chinese Stories";

    renderVideo({}, []);
    renderStoryImages([]);
    renderStoryReading([]);
    renderVocabulary([]);
    renderExercises([]);
    updateLessonNavigation([], [], []);
    renderStorySidebar([], "");
    renderStoryPagination([], "");

    const readingBox = document.getElementById("storyContent");
    if (readingBox) {
      readingBox.innerHTML = `
        <div class="error-card">
          <h3>No published stories available yet</h3>
          <p>New stories are currently being prepared. Please check back soon or explore Lessons in the Learning Hub.</p>
          <a href="index.html#lessons" class="btn btn-primary" style="margin-top:12px;">Back to Learning Hub</a>
        </div>
      `;
    }
    return "";
  }

  // Match visible lesson by ID or fall back to first visible lesson
  const matchedExplicit = lessons.find(row => {
    const id = getValue(row, "id", "ID", "lessonId");
    return storyIdsMatch(id, lessonId);
  });
  const lesson = matchedExplicit || lessons[0];

  const currentLessonId = getValue(lesson, "id", "ID", "lessonId") || lessonId;

  if (!matchedExplicit && lessonId) {
    try {
      const cleanUrl = new URL(window.location.href);
      if (cleanUrl.searchParams.has("id") || cleanUrl.searchParams.has("lesson") || cleanUrl.searchParams.has("story")) {
        cleanUrl.searchParams.set("id", currentLessonId);
        window.history.replaceState({ storyId: currentLessonId }, "", cleanUrl.toString());
      }
    } catch (_) {}
  }

  // Filter strictly by active lesson ID so deleted or unassigned rows never leak from another story
  const storyRows = sortByOrder(filterByLesson(allStoryRows, currentLessonId));
  const vocabularyRows = sortByOrder(filterByLesson(allVocabularyRows, currentLessonId));
  const exerciseRows = sortByOrder(filterByLesson(allExerciseRows, currentLessonId));

  currentLoadedLessonId = currentLessonId;
  currentLoadedLesson = lesson;
  currentLoadedAllLessons = lessons;

  // Render all page sections
  renderLessonHeader(lesson);
  renderVideo(lesson, storyRows);
  renderStoryImages(storyRows);
  renderStoryReading(storyRows);
  renderVocabulary(vocabularyRows);
  renderExercises(exerciseRows);
  updateLessonNavigation(storyRows, vocabularyRows, exerciseRows);
  renderStorySidebar(lessons, currentLessonId);
  renderStoryPagination(lessons, currentLessonId);
  setupStoryProgress(currentLessonId);

  return currentLessonId;
}

function switchStory(targetLessonId, updateUrl = true, shouldScroll = true) {
  if (!targetLessonId) return;

  stopAllStoryPlayback();

  if (!cachedStoryWorkbook.loaded) {
    if (updateUrl) {
      try {
        const nextUrl = new URL(window.location.href);
        nextUrl.searchParams.set("id", targetLessonId);
        window.history.pushState({ storyId: targetLessonId }, "", nextUrl.toString());
      } catch (e) {
        /* ignore */
      }
    }
    loadStoryLesson();
    return;
  }

  const resolvedId = renderActiveStoryById(targetLessonId);

  if (updateUrl) {
    try {
      const nextUrl = new URL(window.location.href);
      nextUrl.searchParams.set("id", resolvedId);
      window.history.pushState({ storyId: resolvedId }, "", nextUrl.toString());
    } catch (e) {
      /* ignore */
    }
  }

  if (shouldScroll) {
    const mainStage = document.getElementById("storiesMainStage") || document.getElementById("stories-view");
    if (mainStage) {
      mainStage.classList.remove("is-switching");
      void mainStage.offsetWidth;
      mainStage.classList.add("is-switching");
      const rect = mainStage.getBoundingClientRect();
      const topOffset = window.innerWidth <= 900 ? 84 : 92;
      const targetTop = Math.max(0, window.pageYOffset + rect.top - topOffset);
      window.scrollTo({ top: targetTop, behavior: "smooth" });
    }
  }
}


/* =========================================================
   RENDER LEFT SIDEBAR STORY MENU & BOTTOM PAGINATION
   ========================================================= */

function renderStorySidebar(lessons, currentLessonId) {
  const sidebar = document.getElementById("storyCourseSidebar");
  if (!sidebar) return;

  if (!lessons || !lessons.length) {
    sidebar.innerHTML = "";
    return;
  }

  const itemsHtml = lessons.map((l, index) => {
    const lId = getValue(l, "id", "ID", "lessonId") || `lesson-0${index + 1}`;
    const cnTitle = getValue(l, "chineseTitle", "ChineseTitle") || getValue(l, "title", "Title") || `Story ${index + 1}`;
    const enTitle = getValue(l, "title", "Title");
    const showEnTitle = Boolean(enTitle && enTitle !== cnTitle);
    const isActive = storyIdsMatch(lId, currentLessonId);
    const prog = getStoryLessonProgress(lId);
    const isDone = isStoryLessonCompleted(lId);
    const isInProgress = !isDone && prog && prog.percent > 0;
    const statusClass = isDone ? "is-done" : (isInProgress ? "is-progress" : "");
    const statusLabel = isDone ? "✓ Done" : (isInProgress ? "In Progress" : "Unread");

    return `
      <button
        type="button"
        class="story-sidebar-btn ${isActive ? "active" : ""}"
        data-story-id="${escapeHTML(lId)}"
        ${isActive ? 'aria-current="page"' : ""}
      >
        <div class="story-sidebar-top">
          <span class="story-sidebar-index">Story ${index + 1}</span>
          <span class="story-sidebar-status ${statusClass}">${escapeHTML(statusLabel)}</span>
        </div>
        <span class="story-sidebar-title-cn">${escapeHTML(cnTitle)}</span>
        ${showEnTitle ? `<span class="story-sidebar-title-en">${escapeHTML(enTitle)}</span>` : ""}
      </button>
    `;
  }).join("");

  sidebar.innerHTML = `
    <div class="stories-sidebar-header">
      <span class="stories-sidebar-kicker">Stories</span>
      <h2 class="stories-sidebar-title">Story Library</h2>
    </div>
    <nav class="stories-nav" aria-label="Story Lessons">
      ${itemsHtml}
    </nav>
  `;

  sidebar.querySelectorAll(".story-sidebar-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      const targetId = btn.getAttribute("data-story-id");
      if (!targetId) return;
      switchStory(targetId, true, true);
    });
  });
}

function renderStoryPagination(lessons, currentLessonId) {
  const container = document.getElementById("storyPaginationCard");
  if (!container) return;

  if (!lessons || lessons.length <= 1) {
    container.innerHTML = `
      <div class="story-pagination-info">
        <h3>Keep Practicing</h3>
        <p>Return to the Learning Hub to discover more lessons and practice pronunciation.</p>
      </div>
      <div class="story-pagination-actions">
        <a href="index.html#lessons" class="btn btn-primary">
          Back to Learning Hub
        </a>
      </div>
    `;
    return;
  }

  const currentIndex = lessons.findIndex(l => {
    const lId = getValue(l, "id", "ID", "lessonId");
    return storyIdsMatch(lId, currentLessonId);
  });

  const prevLesson = currentIndex > 0 ? lessons[currentIndex - 1] : null;
  const nextLesson = currentIndex < lessons.length - 1 && currentIndex >= 0 ? lessons[currentIndex + 1] : null;

  let actionsHtml = "";
  if (prevLesson) {
    const prevId = getValue(prevLesson, "id", "ID", "lessonId");
    const prevTitle = getValue(prevLesson, "chineseTitle") || getValue(prevLesson, "title") || "Previous Story";
    actionsHtml += `
      <a href="story.html?id=${encodeURIComponent(prevId)}" data-story-nav="${escapeHTML(prevId)}" class="btn btn-secondary">
        &larr; Story ${currentIndex}: ${escapeHTML(prevTitle)}
      </a>
    `;
  }

  actionsHtml += `
    <a href="index.html#lessons" class="btn btn-outline">
      Learning Hub
    </a>
  `;

  if (nextLesson) {
    const nextId = getValue(nextLesson, "id", "ID", "lessonId");
    const nextTitle = getValue(nextLesson, "chineseTitle") || getValue(nextLesson, "title") || "Next Story";
    actionsHtml += `
      <a href="story.html?id=${encodeURIComponent(nextId)}" data-story-nav="${escapeHTML(nextId)}" class="btn btn-primary">
        Story ${currentIndex + 2}: ${escapeHTML(nextTitle)} &rarr;
      </a>
    `;
  }

  container.innerHTML = `
    <div class="story-pagination-info">
      <h3>Chinese Story Lessons</h3>
      <p>Currently viewing Story ${currentIndex >= 0 ? currentIndex + 1 : 1} of ${lessons.length}: <strong>${escapeHTML(getValue(lessons[currentIndex] || lessons[0], "title"))}</strong></p>
    </div>
    <div class="story-pagination-actions">
      ${actionsHtml}
    </div>
  `;

  container.querySelectorAll("[data-story-nav]").forEach(link => {
    link.addEventListener("click", (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      const targetId = link.getAttribute("data-story-nav");
      if (targetId) {
        switchStory(targetId, true, true);
      }
    });
  });
}


/* =========================================================
   READ SHEET
   ========================================================= */

function readSheet(
  workbook,
  sheetName
) {

  const sheet =
    workbook.Sheets[
      sheetName
    ];


  if (!sheet) {

    console.warn(
      `Sheet "${sheetName}" was not found.`
    );

    return [];

  }


  return XLSX.utils.sheet_to_json(
    sheet,
    {
      defval: ""
    }
  );

}


/* =========================================================
   ERROR DISPLAY
   ========================================================= */

function showPageError(
  error
) {

  const containers = [
    document.getElementById("storyImageGrid"),
    document.getElementById("storyContent"),
    document.getElementById("vocabularyContent"),
    document.getElementById("exerciseContent")
  ];


  containers.forEach(
    container => {

      if (!container) {
        return;
      }


      container.innerHTML = `

        <div class="error-card">

          <h3>
            Lesson data could not be loaded.
          </h3>

          <p>
            Please check that
            <strong>data/lessons.xlsx</strong>
            exists and that the page is being opened
            through a local web server.
          </p>

          <small>
            ${escapeHTML(error.message)}
          </small>

        </div>

      `;

    }
  );

}


/* =========================================================
   STORY PROGRESS TRACKING (LOCALSTORAGE PERSISTENCE)
   ========================================================= */

function isAuthenticatedMember() {
  return Boolean(window.LinguaAuth && typeof window.LinguaAuth.getState === "function" && window.LinguaAuth.getState().user);
}

function getScopedProgressKey() {
  const uid = window.LinguaAuth?.getState()?.user?.uid;
  return uid ? `linguapath_lesson_progress_${uid}` : "linguapath_lesson_progress";
}

function getCurrentStoryDisplayTitle() {
  if (currentLoadedLesson) {
    return currentLoadedLesson.title
      ? `${currentLoadedLesson.title}${currentLoadedLesson.chineseTitle ? ` (${currentLoadedLesson.chineseTitle})` : ""}`
      : currentLoadedLessonId;
  }
  return currentLoadedLessonId || "Chinese Story Lesson";
}

function getUnifiedProgressSummarySafe() {
  if (isAuthenticatedMember() && window.LinguaAuth && typeof window.LinguaAuth.getProgressSummary === "function") {
    return window.LinguaAuth.getProgressSummary();
  }
  return null;
}

function getStoryLessonProgress(lessonId) {
  if (!isAuthenticatedMember()) {
    return { completed: false, percent: 0 };
  }
  try {
    const raw = localStorage.getItem(getScopedProgressKey());
    const all = raw ? JSON.parse(raw) : {};
    const cleanId = String(lessonId || "").trim();
    const localItem = all[cleanId] || { completed: false, percent: 0 };
    if (window.LinguaAuth && typeof window.LinguaAuth.isLessonCompleted === "function") {
      const cloudDone = window.LinguaAuth.isLessonCompleted(cleanId);
      if (cloudDone) {
        return { ...localItem, completed: true, percent: 100 };
      }
      return {
        ...localItem,
        completed: false,
        percent: localItem.percent >= 100 ? 35 : (localItem.percent || 0)
      };
    }
    return localItem;
  } catch (e) {
    return { completed: false, percent: 0 };
  }
}

function saveStoryLessonProgress(lessonId, percent, completed) {
  if (!isAuthenticatedMember()) return;
  try {
    const cleanId = String(lessonId || "").trim();
    const raw = localStorage.getItem(getScopedProgressKey());
    const all = raw ? JSON.parse(raw) : {};
    const isDone = Boolean(completed || percent >= 100);
    all[cleanId] = {
      percent: isDone ? 100 : Math.min(100, Math.max(0, percent)),
      completed: isDone,
      lastUpdated: Date.now()
    };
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
    console.warn("Could not save story progress to localStorage:", e);
  }
}

function isStoryLessonCompleted(lessonId) {
  if (!isAuthenticatedMember() || !window.LinguaAuth) {
    return false;
  }
  if (typeof window.LinguaAuth.isLessonCompleted === "function") {
    return window.LinguaAuth.isLessonCompleted(lessonId);
  }
  if (typeof window.LinguaAuth.getUserProgress === "function") {
    const cloud = window.LinguaAuth.getUserProgress();
    if (cloud && Array.isArray(cloud.completedLessonIds)) {
      return cloud.completedLessonIds.some(id => storyIdsMatch(id, lessonId));
    }
  }
  return false;
}

function updateStoryProgressUI(lessonId) {
  const btn = document.getElementById("storyProgressToggleBtn");
  const icon = document.getElementById("storyProgressIcon");
  const text = document.getElementById("storyProgressText");
  if (!btn) return;

  const prog = getStoryLessonProgress(lessonId);
  const isDone = isStoryLessonCompleted(lessonId);

  if (isDone) {
    btn.classList.add("is-completed");
    if (icon) icon.textContent = "✓";
    if (text) text.textContent = "Completed";
    btn.setAttribute("title", "Lesson completed! Click to mark incomplete.");
  } else {
    btn.classList.remove("is-completed");
    if (icon) icon.textContent = "○";
    if (text) text.textContent = prog.percent > 0 ? `${prog.percent}% In Progress` : "Mark Complete";
    btn.setAttribute("title", "Click to mark lesson complete");
  }
}

function finishStoryLessonAndReview() {
  if (currentLoadedLessonId && isAuthenticatedMember()) {
    saveStoryLessonProgress(currentLoadedLessonId, 100, true);
    updateStoryProgressUI(currentLoadedLessonId);
    renderStorySidebar(currentLoadedAllLessons, currentLoadedLessonId);
  }
  const title = getCurrentStoryDisplayTitle();
  if (window.LinguaReview && typeof window.LinguaReview.openLessonReviewModal === "function") {
    window.LinguaReview.openLessonReviewModal({
      lessonId: currentLoadedLessonId || "story-lesson",
      title,
      audience: "Story Lesson"
    });
  } else {
    showStoryCompletionModal(title, currentLoadedLessonId, currentLoadedAllLessons);
  }
}

function checkAllExercisesCompleted() {
  const allExercises = document.querySelectorAll(".exercise-item");
  if (!allExercises.length) return;

  const correctCount = document.querySelectorAll(".exercise-item .exercise-option.correct").length;
  if (correctCount >= allExercises.length) {
    if (!isStoryLessonCompleted(currentLoadedLessonId)) {
      finishStoryLessonAndReview();
    }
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

let lastStoryCompletionModalContext = null;

function refreshOpenStoryCompletionModal() {
  const modal = document.getElementById("completionModal");
  if (!modal || !modal.classList.contains("active") || !lastStoryCompletionModalContext) return;
  showStoryCompletionModal(
    lastStoryCompletionModalContext.lessonTitle,
    lastStoryCompletionModalContext.lessonId,
    lastStoryCompletionModalContext.lessons
  );
}

function showStoryCompletionModal(lessonTitle, lessonId, lessons) {
  const modal = document.getElementById("completionModal");
  if (!modal) return;

  lastStoryCompletionModalContext = { lessonTitle, lessonId, lessons };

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
      statusEl.textContent = `🌟 Outstanding achievement! You've completed ${count} ${count === 1 ? "lesson" : "lessons"} and reached ${levelInfo.rank} (${levelInfo.chineseRank}) rank! Keep up your streak!`;
    } else {
      const needed = Math.max(1, levelInfo.nextRequired - count);
      const nextLabel = levelInfo.nextRankLabel || String(levelInfo.nextRankName || "Next").replace(/^Next:\s*/i, "");
      statusEl.textContent = `You've completed ${count} ${count === 1 ? "lesson" : "lessons"}. Current rank: ${levelInfo.rank} (${levelInfo.chineseRank}) — complete ${needed} more to reach ${nextLabel}!`;
    }
  }

  // Find next lesson if available
  const list = lessons || [];
  const currIdx = list.findIndex(l => storyIdsMatch(l.id || l.lessonId, lessonId));
  const nextLesson = (currIdx >= 0 && currIdx + 1 < list.length)
    ? list[currIdx + 1]
    : list.find(l => !storyIdsMatch(l.id || l.lessonId, lessonId));

  const actionsContainer = document.getElementById("completionModalActions");
  if (actionsContainer) {
    actionsContainer.innerHTML = "";

    const reviewBtn = document.createElement("button");
    reviewBtn.type = "button";
    reviewBtn.className = "btn btn-primary";
    reviewBtn.textContent = "⭐ Leave a Lesson Review";
    reviewBtn.addEventListener("click", () => {
      closeStoryCompletionModal();
      if (window.LinguaReview && typeof window.LinguaReview.openLessonReviewModal === "function") {
        window.LinguaReview.openLessonReviewModal({
          lessonId: lessonId || currentLoadedLessonId || "story-lesson",
          title: lessonTitle || getCurrentStoryDisplayTitle(),
          audience: "Story Lesson"
        });
      }
    });
    actionsContainer.appendChild(reviewBtn);

    if (nextLesson) {
      const nextId = nextLesson.id || nextLesson.lessonId;
      const nextBtn = document.createElement("a");
      nextBtn.href = `story.html?id=${encodeURIComponent(nextId)}`;
      nextBtn.className = "btn btn-secondary";
      nextBtn.textContent = `Next: ${nextLesson.title || "Next Lesson"} →`;
      nextBtn.addEventListener("click", (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        closeStoryCompletionModal();
        switchStory(nextId, true, true);
      });
      actionsContainer.appendChild(nextBtn);
    }

    const hubBtn = document.createElement("a");
    hubBtn.href = "index.html#lessons";
    hubBtn.className = "btn btn-secondary";
    hubBtn.textContent = "Learning Hub";
    actionsContainer.appendChild(hubBtn);

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "btn btn-secondary";
    closeBtn.textContent = "Close";
    closeBtn.addEventListener("click", closeStoryCompletionModal);
    actionsContainer.appendChild(closeBtn);
  }

  modal.classList.add("active");
  modal.setAttribute("aria-hidden", "false");
  document.body.style.overflow = "hidden";
}

function closeStoryCompletionModal() {
  lastStoryCompletionModalContext = null;
  const modal = document.getElementById("completionModal");
  if (!modal) return;
  modal.classList.remove("active");
  modal.setAttribute("aria-hidden", "true");
  document.body.style.overflow = "";
}

function setupStoryCompletionModalListeners() {
  const modal = document.getElementById("completionModal");
  const closeBtn = document.getElementById("closeCompletionModalBtn");

  if (closeBtn) {
    closeBtn.addEventListener("click", closeStoryCompletionModal);
  }
  if (modal) {
    modal.addEventListener("click", (e) => {
      if (e.target === modal) {
        closeStoryCompletionModal();
      }
    });
  }
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && modal && modal.classList.contains("active")) {
      closeStoryCompletionModal();
    }
  });
}

function setupStoryProgress(lessonId) {
  const current = getStoryLessonProgress(lessonId);
  // Mark as started (e.g. 35% in progress) for signed-in learners if not started yet
  if (isAuthenticatedMember() && !isStoryLessonCompleted(lessonId) && current.percent === 0) {
    saveStoryLessonProgress(lessonId, 35, false);
  }
  updateStoryProgressUI(lessonId);
  renderStorySidebar(currentLoadedAllLessons, lessonId);

  const btn = document.getElementById("storyProgressToggleBtn");
  if (btn && !btn.dataset.bound) {
    btn.dataset.bound = "true";
    btn.addEventListener("click", () => {
      if (!isAuthenticatedMember()) {
        if (window.LinguaAuthUI && typeof window.LinguaAuthUI.openAuthModal === "function") {
          window.LinguaAuthUI.openAuthModal("signin");
        }
        if (window.LinguaAuthUI && typeof window.LinguaAuthUI.showToast === "function") {
          window.LinguaAuthUI.showToast("Please sign in to mark stories complete and track your streak.", "info");
        }
        return;
      }
      const activeId = currentLoadedLessonId || lessonId;
      const isDone = isStoryLessonCompleted(activeId);
      const newDone = !isDone;
      saveStoryLessonProgress(activeId, newDone ? 100 : 35, newDone);
      updateStoryProgressUI(activeId);
      renderStorySidebar(currentLoadedAllLessons, activeId);

      if (newDone) {
        const title = currentLoadedLesson
          ? (currentLoadedLesson.title ? `${currentLoadedLesson.title} (${currentLoadedLesson.chineseTitle || ""})` : activeId)
          : activeId;
        showStoryCompletionModal(title, activeId, currentLoadedAllLessons);
      }
    });
  }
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
  // Unified modal wiring, bell click handler, calendar fallback, and scheduler
  // are managed centrally by window.LinguaReminder in auth-ui.js.
  updateReminderBellUI();
  updatePermissionCardUI();
  updateReminderGoalStatusUI();
  window.addEventListener("storage", (e) => {
    if (e.key === DAILY_REMINDER_STORAGE_KEY) {
      updateReminderBellUI();
    }
  });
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
   REELS & STORIES SYSTEM (2-TAB SUB-NAV & EXCEL SYNC)
========================================================= */

const REELS_EXCEL_FILE = "data/reels_stories.xlsx";
const REELS_STORAGE_FAVORITES_KEY = "linguapath_favorite_reels";

const FALLBACK_REELS_DATA = [
  {
    id: "cny_01",
    type: "reel",
    holiday_id: "cny",
    title: "红包拿来 - Red Packet Tradition",
    video_path: "assets/video/reel-01-mx1bhpp5-qhvj.mp4",
    thumbnail_path: "assets/images/reel-01-cover-mx1bhupi-8mg4.jpg",
    duration_sec: 15,
    status: "active",
    text_cn: "过年好！恭喜发财，红包拿来！祝你新年快乐，身体健康，万事如意！",
    text_pinyin: "Guònián hǎo! Gōngxǐ fācái, hóngbāo nálái! Zhù nǐ xīnnián kuàilè, shēntǐ jiànkāng, wànshì rúyì!",
    text_en: "Happy New Year! Wishing you prosperity, hand over the red envelope! Happy New Year, good health, and may all your wishes come true!",
    text_my: "နှစ်သစ်မှာ မင်္ဂလာပါ! စီးပွားဥစ္စာ တိုးတက်ပါစေ၊ အင်ပါအိုနီပေးပါ! နှစ်သစ်မှာ ပျော်ရွှင်ပါစေ၊ ကျန်းမာပါစေ၊ လိုအင်ဆန္ဒ ပြည့်ဝပါစေ!"
  },
  {
    id: "grammar_01",
    type: "reel",
    holiday_id: "grammar",
    title: "四声歌 - Mastering the 4 Chinese Tones",
    video_path: "assets/video/reel-02-mx1bje5c-i2n4.mp4",
    thumbnail_path: "assets/images/reel-02-cover-mx1bjifo-azpd.jpg",
    duration_sec: 20,
    status: "active",
    text_cn: "一声高高平又平，二声由低往上升，三声先降然后再扬起，四声重重从高降到低！",
    text_pinyin: "Yī shēng gāogāo píng yòu píng, èr shēng yóu dī wǎngshàng shēng, sān shēng xiān jiàng ránhòu zài yángqǐ, sì shēng zhòngzhòng cóng gāo jiàng dào dī!",
    text_en: "1st tone is high and flat, 2nd tone rises, 3rd tone dips then climbs, 4th tone drops sharply!",
    text_my: "အသံထွက် ၁ က မြင့်ပြီးညီတယ်၊ အသံ ၂ က အောက်ကနေ အပေါ်တက်တယ်၊ အသံ ၃ က ဆင်းပြီးမှ ပြန်တက်တယ်၊ အသံ ၄ က အမြင့်ကနေ ပြတ်ပြတ်ဆင်းတယ်!"
  },
  {
    id: "daily_01",
    type: "reel",
    holiday_id: "daily",
    title: "早安打招呼 - Morning Greetings",
    video_path: "assets/video/reel-03-mx1blndi-lehx.mp4",
    thumbnail_path: "assets/images/reel-03-cover-mx1bltof-8js7.jpg",
    duration_sec: 10,
    status: "active",
    text_cn: "早上好！今天天气真好，你吃早饭了吗？祝你有美好的一天！",
    text_pinyin: "Zǎoshang hǎo! Jīntiān tiānqì zhēn hǎo, nǐ chī zǎofàn le ma? Zhù nǐ yǒu měihǎo de yì tiān!",
    text_en: "Good morning! The weather is lovely today, have you eaten breakfast? Have a wonderful day!",
    text_my: "မင်္ဂလာနံနက်ခင်းပါ! ဒီနေ့ ရာသီဥတု သိပ်ကောင်းတယ်၊ မနက်စာ စားပြီးပြီလား? ကောင်းသောနေ့လေး ဖြစ်ပါစေ!"
  },
  {
    id: "culture_01",
    type: "reel",
    holiday_id: "culture",
    title: "中国茶道 - Chinese Tea Etiquette",
    video_path: "assets/video/reel-04-mx1bkk52-yx0f.mp4",
    thumbnail_path: "assets/images/reel-04-cover-mx1bkoei-knap.jpg",
    duration_sec: 16,
    status: "active",
    text_cn: "客来敬茶是中国的传统礼节。双手端茶，轻道一声请用茶，充满温情与敬意。",
    text_pinyin: "Kè lái jìng chá shì Zhōngguó de chuántǒng lǐjié. Shuāngshǒu duān chá, qīng dào yì shēng qǐng yòng chá, chōngmǎn wēnqíng yǔ jìngyì.",
    text_en: "Serving tea to guests is a cherished Chinese tradition. Present the cup with both hands to show warmth and respect.",
    text_my: "ဧည့်သည်ကို လက်ဖက်ရည် တည်ခင်းခြင်းသည် တရုတ်ရိုးရာယဉ်ကျေးမှုဖြစ်သည်။ လက်နှစ်ဖက်ဖြင့် ကမ်းပေးပြီး ရိုသေလေးစားမှုကို ပြသသည်။"
  },
  {
    id: "story_01",
    type: "story",
    holiday_id: "daily",
    title: "小明的一天 - Xiaoming's Day",
    video_path: "assets/video/story-01-mx1f0puh-re52.mp4",
    thumbnail_path: "assets/images/story-01-cover-mx1lzo87-kjr0.jpg",
    duration_sec: 45,
    status: "active",
    text_cn: "小明早上七点起床。他洗脸刷牙。他吃早饭。然后，他去学校。他很开心。",
    text_pinyin: "Xiǎomíng zǎoshang qī diǎn qǐchuáng. Tā xǐliǎn shuāyá. Tā chī zǎofàn. Ránhòu, tā qù xuéxiào. Tā hěn kāixīn.",
    text_en: "Xiaoming gets up at seven in the morning. He washes his face and brushes his teeth. He eats breakfast. Then he goes to school. He is very happy.",
    text_my: "ရှောင်မင်း မနက် ၇ နာရီမှာ အိပ်ရာထပါတယ်။ မျက်နှာသစ် သွားတိုက်ပြီး မနက်စာ စားပါတယ်။ ပြီးတော့ ကျောင်းသွားပါတယ်။ သူ အရမ်း ပျော်ရွှင်နေပါတယ်။"
  },
  {
    id: "story_02",
    type: "story",
    holiday_id: "daily",
    title: "小明买水果 - Xiaoming Buys Fruit",
    video_path: "assets/video/story-02-mx1m2kuq-974q.mp4",
    thumbnail_path: "assets/images/story-02-cover-mx1m2p1a-t0gs.jpg",
    duration_sec: 50,
    status: "active",
    text_cn: "今天天气真好！小明去水果市场。市场里有很多新鲜的红苹果。他买了三个大苹果。苹果又甜又好吃，他真开心！",
    text_pinyin: "Jīntiān tiānqì zhēn hǎo! Xiǎomíng qù shuǐguǒ shìchǎng. Shìchǎng lǐ yǒu hěn duō xīnxiān de hóng píngguǒ. Tā mǎi le sān gè dà píngguǒ. Píngguǒ yòu tián yòu hǎochī, tā zhēn kāixīn!",
    text_en: "The weather is great today! Xiaoming goes to the fruit market. There are many fresh red apples in the market. He bought three big apples. The apples are sweet and delicious, he is very happy!",
    text_my: "ဒီနေ့ ရာသီဥတု သိပ်ကောင်းတယ်! ရှောင်မင်း သစ်သီးဈေးကို သွားပါတယ်။ ဈေးထဲမှာ လတ်ဆတ်တဲ့ ပန်းသီးနီတွေ အများကြီးရှိတယ်။ သူ ပန်းသီးကြီး ၃ လုံး ဝယ်ခဲ့ပါတယ်။ ပန်းသီးတွေက ချိုပြီး အရသာရှိလို့ သူ အရမ်း ပျော်ရွှင်နေပါတယ်။"
  }
];

let allLoadedVideos = [];
let currentReelCategory = "all";
let currentActiveReelItem = null;
let loadedReelCategories = [];

const subtitlePreferences = {
  cn: true,
  pinyin: true,
  en: true,
  my: true
};

function normalizeStudentReelCategories(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  raw.forEach((item) => {
    if (!item) return;
    const id = String(typeof item === "string" ? item : item.id || "").trim();
    const name = String(typeof item === "string" ? item : item.name || item.label || id).trim();
    if (!id || !name) return;
    const key = id.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ id, name });
  });
  return out;
}

async function loadReelCategoriesFromConfig() {
  try {
    if (window.LinguaAuth && typeof window.LinguaAuth.getSiteConfig === "function") {
      const authCfg = window.LinguaAuth.getSiteConfig();
      if (authCfg && Array.isArray(authCfg.reelCategories)) {
        loadedReelCategories = normalizeStudentReelCategories(authCfg.reelCategories);
      }
    }
  } catch (_) {}

  try {
    if (window.LinguaBackend && typeof window.LinguaBackend.loadSiteConfigFast === "function") {
      const fastCfg = await window.LinguaBackend.loadSiteConfigFast();
      if (fastCfg && Array.isArray(fastCfg.reelCategories)) {
        loadedReelCategories = normalizeStudentReelCategories(fastCfg.reelCategories);
        return loadedReelCategories;
      }
    }
  } catch (_) {}

  try {
    const res = await fetch(`data/site-config.json?t=${Date.now()}`, { cache: "no-store" });
    const ct = res && res.headers ? String(res.headers.get("content-type") || "") : "";
    if (res.ok && !/text\/html/i.test(ct)) {
      const cfg = await res.json();
      if (cfg && Array.isArray(cfg.reelCategories)) {
        loadedReelCategories = normalizeStudentReelCategories(cfg.reelCategories);
      }
    }
  } catch (_) {}

  return loadedReelCategories;
}

function getLegacyHolidayStyle(normId) {
  switch (normId) {
    case "cny":
      return { label: "Spring Festival", bgClass: "badge-cny" };
    case "lantern":
      return { label: "Lantern Festival", bgClass: "badge-lantern" };
    case "dragonboat":
      return { label: "Dragon Boat", bgClass: "badge-dragonboat" };
    case "midautumn":
      return { label: "Mid-Autumn", bgClass: "badge-midautumn" };
    case "qixi":
      return { label: "Qixi Festival", bgClass: "badge-qixi" };
    case "qingming":
      return { label: "Qingming", bgClass: "badge-qingming" };
    case "daily":
      return { label: "Daily Conversation", bgClass: "badge-daily" };
    case "kids":
      return { label: "Kids & Fun", bgClass: "badge-kids" };
    case "grammar":
      return { label: "Grammar & Tones", bgClass: "badge-grammar" };
    case "culture":
      return { label: "Culture & Customs", bgClass: "badge-culture" };
    default:
      return null;
  }
}

// Category Info & Tag Mapping Helper
function getHolidayCategoryInfo(holidayId) {
  const norm = String(holidayId || "").trim().toLowerCase();
  const legacy = getLegacyHolidayStyle(norm);
  const customCat = loadedReelCategories.find((c) => String(c.id || "").trim().toLowerCase() === norm);
  if (customCat) {
    return {
      label: customCat.name,
      badgeText: customCat.name,
      filterGroup: customCat.id,
      bgClass: legacy ? legacy.bgClass : "badge-default"
    };
  }
  if (legacy) {
    return {
      label: legacy.label,
      badgeText: legacy.label,
      filterGroup: norm,
      bgClass: legacy.bgClass
    };
  }
  if (norm) {
    const formatted = norm
      .replace(/[-_]+/g, " ")
      .replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
    return { label: formatted, badgeText: formatted, filterGroup: norm, bgClass: "badge-default" };
  }
  return { label: "Short Reel", badgeText: "Short Reel", filterGroup: "all", bgClass: "badge-default" };
}

// Favorite persistence helpers
function getFavoriteReelIds() {
  try {
    const raw = localStorage.getItem(REELS_STORAGE_FAVORITES_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch (e) {
    return [];
  }
}

function isReelFavorited(id) {
  const favs = getFavoriteReelIds();
  return favs.includes(String(id));
}

function toggleReelFavorite(id) {
  let favs = getFavoriteReelIds();
  const idStr = String(id);
  const isFav = favs.includes(idStr);
  if (isFav) {
    favs = favs.filter(x => x !== idStr);
  } else {
    favs.push(idStr);
  }
  try {
    localStorage.setItem(REELS_STORAGE_FAVORITES_KEY, JSON.stringify(favs));
  } catch (e) {}
  return !isFav;
}

// Share helper with Clipboard & Toast
async function shareReelItem(item) {
  const url = `${window.location.origin}${window.location.pathname}?tab=reels&reel=${encodeURIComponent(item.id)}`;
  const shareData = {
    title: `JiedeEdu Reel: ${item.title || "Mandarin Short Video"}`,
    text: `Watch "${item.title || "Chinese Short Reel"}" on JiedeEdu!`,
    url: url
  };

  if (navigator.share && navigator.canShare && navigator.canShare(shareData)) {
    try {
      await navigator.share(shareData);
      return;
    } catch (e) {
      /* User cancelled or fallback */
    }
  }

  // Fallback: Copy to clipboard
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(url);
      showInAppReminderToast("Link Copied! 🔗", "Reel link copied to your clipboard.");
    } else {
      const input = document.createElement("input");
      input.value = url;
      document.body.appendChild(input);
      input.select();
      document.execCommand("copy");
      document.body.removeChild(input);
      showInAppReminderToast("Link Copied! 🔗", "Reel link copied to your clipboard.");
    }
  } catch (err) {
    showInAppReminderToast("Reel Link", url);
  }
}

// Tab Switching
function switchStoriesReelsTab(tabName, updateUrl = true) {
  const tabBtnStories = document.getElementById("tabBtnStories");
  const tabBtnReels = document.getElementById("tabBtnReels");
  const storiesView = document.getElementById("stories-view");
  const reelsView = document.getElementById("reels-view");

  if (!tabBtnStories || !tabBtnReels || !storiesView || !reelsView) return;

  const isReels = tabName === "reels";

  if (isReels) {
    tabBtnReels.classList.add("active");
    tabBtnReels.setAttribute("aria-selected", "true");
    tabBtnStories.classList.remove("active");
    tabBtnStories.setAttribute("aria-selected", "false");

    storiesView.style.display = "none";
    storiesView.classList.remove("active");
    reelsView.style.display = "block";
    reelsView.classList.add("active");

    // Pause story video & audio if playing
    stopCurrentStoryAudio();
    const storyVideo = document.getElementById("lessonVideo");
    if (storyVideo && !storyVideo.paused) {
      storyVideo.pause();
    }
    const storyEmbed = document.getElementById("lessonVideoEmbed");
    if (storyEmbed && storyEmbed.getAttribute("src")) {
      storyEmbed.removeAttribute("src");
      const coverEl = document.getElementById("storyVideoCover");
      if (coverEl) {
        coverEl.hidden = false;
        coverEl.classList.remove("is-hidden");
        coverEl.setAttribute("aria-hidden", "false");
      }
    }
  } else {
    tabBtnStories.classList.add("active");
    tabBtnStories.setAttribute("aria-selected", "true");
    tabBtnReels.classList.remove("active");
    tabBtnReels.setAttribute("aria-selected", "false");

    storiesView.style.display = "block";
    storiesView.classList.add("active");
    reelsView.style.display = "none";
    reelsView.classList.remove("active");

    // Pause reel modal video if playing
    closeReelModalPlayer();
  }

  if (updateUrl && window.history && window.history.replaceState) {
    const url = new URL(window.location.href);
    url.searchParams.set("tab", isReels ? "reels" : "stories");
    window.history.replaceState(null, "", url.toString());
  }
}

function getActiveReelsOnly() {
  return (Array.isArray(allLoadedVideos) ? allLoadedVideos : []).filter((item) => {
    const type = String(item && item.type ? item.type : "").trim().toLowerCase();
    const status = String(item && item.status ? item.status : "active").trim().toLowerCase();
    return type === "reel" && status === "active";
  });
}

function getVisibleReelCategoriesForStudents() {
  const activeReels = getActiveReelsOnly();
  const countByCat = new Map();
  activeReels.forEach((item) => {
    const cid = String(item && item.holiday_id ? item.holiday_id : "").trim().toLowerCase();
    if (!cid) return;
    countByCat.set(cid, (countByCat.get(cid) || 0) + 1);
  });

  const visible = [];
  const added = new Set();

  // Preserve Admin-configured category order, showing ONLY categories with >= 1 active reel
  loadedReelCategories.forEach((cat) => {
    const cid = String(cat.id || "").trim().toLowerCase();
    if (!cid || added.has(cid)) return;
    const count = countByCat.get(cid) || 0;
    if (count > 0) {
      added.add(cid);
      visible.push({ id: cat.id, name: cat.name, count });
    }
  });

  // Also include any active reel categories not yet saved in loadedReelCategories
  countByCat.forEach((count, cid) => {
    if (count <= 0 || added.has(cid)) return;
    added.add(cid);
    const info = getHolidayCategoryInfo(cid);
    visible.push({ id: cid, name: info.label, count });
  });

  return visible;
}

function renderDynamicReelCategoryChips() {
  const bar = document.getElementById("reelsFilterChips");
  if (!bar) return;

  const visibleCategories = getVisibleReelCategoriesForStudents();
  const curNorm = String(currentReelCategory || "all").trim().toLowerCase();
  const hasCurrent =
    curNorm === "all" ||
    visibleCategories.some((c) => String(c.id || "").trim().toLowerCase() === curNorm);
  if (!hasCurrent) {
    currentReelCategory = "all";
  }

  const activeFilterNorm = String(currentReelCategory || "all").trim().toLowerCase();
  const chipsHtml = [
    `<button type="button" class="track-pill filter-chip ${activeFilterNorm === "all" ? "active" : ""}" data-filter="all"><span>All Reels</span></button>`,
    ...visibleCategories.map((cat) => {
      const isActive = activeFilterNorm === String(cat.id || "").trim().toLowerCase();
      return `<button type="button" class="track-pill filter-chip ${isActive ? "active" : ""}" data-filter="${escapeHTML(
        cat.id
      )}"><span>${escapeHTML(cat.name)}</span></button>`;
    })
  ].join("");

  bar.innerHTML = chipsHtml;
  bar.querySelectorAll(".filter-chip, .track-pill").forEach((chip) => {
    chip.addEventListener("click", () => {
      setReelCategoryFilter(chip.dataset.filter || "all");
    });
  });
}

// Category Filter for Reels Grid
function setReelCategoryFilter(category, updateUrl = true) {
  const requested = String(category || "all").trim();
  const reqNorm = requested.toLowerCase();
  const visibleCategories = getVisibleReelCategoriesForStudents();
  const matched = visibleCategories.find((c) => String(c.id || "").trim().toLowerCase() === reqNorm);

  currentReelCategory = reqNorm === "all" ? "all" : matched ? matched.id : "all";

  // Update active chip
  const chips = document.querySelectorAll("#reelsFilterChips .filter-chip, #reelsFilterChips .track-pill");
  chips.forEach((chip) => {
    chip.classList.toggle(
      "active",
      String(chip.dataset.filter || "").trim().toLowerCase() === String(currentReelCategory).toLowerCase()
    );
  });

  renderFilteredReelsGrid();

  if (updateUrl && window.history && window.history.replaceState) {
    const url = new URL(window.location.href);
    if (currentReelCategory === "all") {
      url.searchParams.delete("filter");
    } else {
      url.searchParams.set("filter", currentReelCategory);
    }
    window.history.replaceState(null, "", url.toString());
  }
}

function renderFilteredReelsGrid() {
  const container = document.getElementById("reelsVideoGrid");
  const countInfo = document.getElementById("reelsCountInfo");
  const emptyState = document.getElementById("reelsEmptyState");
  if (!container) return;

  const activeFilterNorm = String(currentReelCategory || "all").trim().toLowerCase();

  // Filter active reels
  const reels = getActiveReelsOnly().filter((item) => {
    if (activeFilterNorm === "all") return true;
    const holId = String(item.holiday_id || "").trim().toLowerCase();
    return holId === activeFilterNorm;
  });

  if (countInfo) {
    if (activeFilterNorm === "all") {
      countInfo.innerHTML = `Showing <strong>${reels.length}</strong> active ${reels.length === 1 ? "reel" : "reels"}`;
    } else {
      const activeCatLabel = getHolidayCategoryInfo(currentReelCategory).label;
      countInfo.innerHTML = `Showing <strong>${reels.length}</strong> ${escapeHTML(activeCatLabel)} ${reels.length === 1 ? "reel" : "reels"}`;
    }
  }

  if (reels.length === 0) {
    container.innerHTML = "";
    if (emptyState) emptyState.style.display = "block";
    return;
  }

  if (emptyState) emptyState.style.display = "none";
  container.innerHTML = "";

  reels.forEach(item => {
    const card = createReelCardElement(item);
    container.appendChild(card);
  });
}

function createReelCardElement(item) {
  const card = document.createElement("article");
  card.className = "reel-video-card";
  card.id = `reel-card-${item.id}`;
  card.setAttribute("tabindex", "0");
  card.setAttribute("role", "button");
  card.setAttribute("aria-label", `Play short reel: ${item.title || "Mandarin Reel"}`);

  const catInfo = getHolidayCategoryInfo(item.holiday_id);
  const durationText = item.duration_sec ? `${item.duration_sec}s` : "15s";
  const isFav = isReelFavorited(item.id);

  const rawVideoStr = String(item.video_path || "").trim();
  const parsedReelVid =
    window.LinguaBackend && typeof window.LinguaBackend.parseExternalVideoSource === "function"
      ? window.LinguaBackend.parseExternalVideoSource(rawVideoStr)
      : { thumbnailUrl: "" };
  const rawThumb = String(item.thumbnail_path || (parsedReelVid && parsedReelVid.thumbnailUrl) || "assets/images/reel-01-cover-mx1bhupi-8mg4.jpg");
  const thumbSrc = backendAssetUrl(rawThumb);

  card.innerHTML = `
    <div class="reel-card-thumb-wrap">
      <img
        src="${escapeHTML(thumbSrc)}"
        data-raw-src="${escapeHTML(rawThumb)}"
        alt="${escapeHTML(item.title || "Reel thumbnail")}"
        class="reel-card-thumb-img"
        loading="lazy"
        decoding="async"
        onerror="if(window.LinguaBackend&&window.LinguaBackend.handleImgErrorWithFallback){window.LinguaBackend.handleImgErrorWithFallback(this,'assets/images/reel-01-cover-mx1bhupi-8mg4.jpg',this.dataset.rawSrc);}else{this.onerror=null;this.src='assets/images/reel-01-cover-mx1bhupi-8mg4.jpg';}"
      />

      <div class="reel-card-overlay-gradient"></div>

      <!-- Floating Badges -->
      <div class="reel-card-top-badges">
        <span class="reel-card-category-badge ${catInfo.bgClass}">${escapeHTML(catInfo.badgeText)}</span>
        <span class="reel-card-duration-badge">⏱ ${escapeHTML(durationText)}</span>
      </div>

      <!-- Center Play Icon with Animation -->
      <div class="reel-card-play-btn" aria-hidden="true">
        <span class="play-triangle">▶</span>
      </div>

      <!-- Quick Action Buttons -->
      <div class="reel-card-quick-actions">
        <button
          type="button"
          class="btn-reel-mini-action btn-reel-like ${isFav ? "active" : ""}"
          data-reel-id="${escapeHTML(item.id)}"
          aria-label="${isFav ? "Remove from Favorites" : "Add to Favorites"}"
          title="Favorite"
        >
          <span class="like-heart">${isFav ? "❤️" : "🤍"}</span>
        </button>

        <button
          type="button"
          class="btn-reel-mini-action btn-reel-share"
          data-reel-id="${escapeHTML(item.id)}"
          aria-label="Share this reel"
          title="Share"
        >
          <span>🔗</span>
        </button>
      </div>

      <!-- Card Caption Info at Bottom -->
      <div class="reel-card-bottom-info">
        <h3 class="reel-card-title">${escapeHTML(item.title || "Mandarin Short")}</h3>
        <p class="reel-card-pinyin">${escapeHTML(item.text_pinyin || "")}</p>
        <p class="reel-card-snippet">${escapeHTML(item.text_en || item.text_cn || "")}</p>
      </div>
    </div>
  `;

  // Open modal on card click (unless clicking mini actions)
  card.addEventListener("click", (e) => {
    if (e.target.closest(".btn-reel-mini-action")) return;
    openReelModalPlayer(item);
  });

  card.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      if (e.target.closest(".btn-reel-mini-action")) return;
      e.preventDefault();
      openReelModalPlayer(item);
    }
  });

  // Like button
  const likeBtn = card.querySelector(".btn-reel-like");
  if (likeBtn) {
    likeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const newStatus = toggleReelFavorite(item.id);
      likeBtn.classList.toggle("active", newStatus);
      const heart = likeBtn.querySelector(".like-heart");
      if (heart) heart.textContent = newStatus ? "❤️" : "🤍";
      showInAppReminderToast(
        newStatus ? "Added to Favorites ❤️" : "Removed from Favorites",
        `"${item.title}" saved to your personal study list.`
      );
    });
  }

  // Share button
  const shareBtn = card.querySelector(".btn-reel-share");
  if (shareBtn) {
    shareBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      shareReelItem(item);
    });
  }

  return card;
}

// Modal Video Player with Quad-Language Subtitles
function openReelModalPlayer(item) {
  if (!item) return;
  currentActiveReelItem = item;

  const modal = document.getElementById("reelPlayerModal");
  const video = document.getElementById("reelModalVideo");
  const title = document.getElementById("reelModalTitle");
  const badge = document.getElementById("reelModalBadge");
  const duration = document.getElementById("reelModalDuration");
  const subCn = document.getElementById("reelSubCn");
  const subPinyin = document.getElementById("reelSubPinyin");
  const subEn = document.getElementById("reelSubEn");
  const subMy = document.getElementById("reelSubMy");
  const likeBtn = document.getElementById("reelModalLikeBtn");
  const likeIcon = document.getElementById("reelModalLikeIcon");
  const likeLabel = document.getElementById("reelModalLikeLabel");

  if (!modal || !video) return;

  // Stop background narration / audio
  stopCurrentStoryAudio();

  const catInfo = getHolidayCategoryInfo(item.holiday_id);
  if (title) title.textContent = item.title || "Mandarin Short Reel";
  const reelFsBtn = document.getElementById("reelModalFullscreenBtn");
  if (reelFsBtn) {
    reelFsBtn.setAttribute("data-lp-video-title", item.title || "Mandarin Short Reel");
  }
  if (badge) {
    badge.textContent = catInfo.badgeText;
    badge.className = `reel-badge-pill ${catInfo.bgClass}`;
  }
  if (duration) duration.textContent = item.duration_sec ? `${item.duration_sec}s` : "15s";

  // Subtitles
  if (subCn) subCn.textContent = item.text_cn || "";
  if (subPinyin) subPinyin.textContent = item.text_pinyin || "";
  if (subEn) subEn.textContent = item.text_en || "";
  if (subMy) subMy.textContent = item.text_my || "";

  applySubtitleToggles();

  // Favorite button state
  const isFav = isReelFavorited(item.id);
  if (likeBtn) {
    likeBtn.classList.toggle("active", isFav);
    if (likeIcon) likeIcon.textContent = isFav ? "❤️" : "🤍";
    if (likeLabel) likeLabel.textContent = isFav ? "Favorited" : "Favorite";
  }

  // Set video source and play (Embed iframe for YouTube/Drive; HTML5 <video> with GitHub/Cloudflare fallback for uploads/GCS/MP4)
  const rawVideoPath = String(item.video_path || "assets/video/reel-01-mx1bhpp5-qhvj.mp4");
  const parsedVid =
    window.LinguaBackend && typeof window.LinguaBackend.parseExternalVideoSource === "function"
      ? window.LinguaBackend.parseExternalVideoSource(rawVideoPath)
      : { isEmbed: false, isExternal: false, streamUrl: "", embedUrl: "", autoplayEmbedUrl: "", thumbnailUrl: "" };
  const rawPosterPath = String(item.thumbnail_path || (parsedVid && parsedVid.thumbnailUrl) || "assets/images/reel-01-cover-mx1bhupi-8mg4.jpg");
  const videoSrc = parsedVid && parsedVid.isExternal && parsedVid.streamUrl ? parsedVid.streamUrl : backendAssetUrl(rawVideoPath);
  const posterSrc = backendAssetUrl(rawPosterPath);
  const statusEl = document.getElementById("reelPlayerStatus");
  if (statusEl) {
    statusEl.hidden = true;
    statusEl.textContent = "";
  }

  const stageEl = modal.querySelector(".reel-modal-stage");
  const existingEmbed = document.getElementById("reelModalEmbed");
  if (existingEmbed) {
    existingEmbed.src = "about:blank";
    existingEmbed.remove();
  }

  video.onerror = null;
  video.onloadeddata = null;
  if (window.LinguaBackend && typeof window.LinguaBackend.resetMediaFallbackState === "function") {
    window.LinguaBackend.resetMediaFallbackState(video);
  }

  if (parsedVid && parsedVid.isEmbed && parsedVid.embedUrl && stageEl) {
    video.pause();
    video.removeAttribute("src");
    video.load();
    video.hidden = true;
    video.style.display = "none";

    const iframe = document.createElement("iframe");
    iframe.id = "reelModalEmbed";
    iframe.className = "reel-vertical-embed";
    iframe.src = parsedVid.autoplayEmbedUrl || parsedVid.embedUrl;
    iframe.title = item.title || "Mandarin Short Reel";
    iframe.setAttribute("allow", "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen");
    iframe.setAttribute("allowfullscreen", "");
    iframe.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
    iframe.setAttribute("data-fs-title", item.title || "Mandarin Short Reel");
    const badgesEl = stageEl.querySelector(".reel-modal-floating-badges");
    if (badgesEl) {
      stageEl.insertBefore(iframe, badgesEl);
    } else {
      stageEl.appendChild(iframe);
    }
    if (reelFsBtn) {
      reelFsBtn.setAttribute("data-lp-video-target", "#reelModalEmbed");
    }
  } else {
    video.hidden = false;
    video.style.display = "";
    if (window.LinguaBackend && typeof window.LinguaBackend.resolvePosterWithFallback === "function") {
      window.LinguaBackend.resolvePosterWithFallback(video, rawPosterPath, "assets/images/reel-01-cover-mx1bhupi-8mg4.jpg");
    } else {
      video.poster = posterSrc;
    }

    const reelResilience =
      window.LinguaAudio && typeof window.LinguaAudio.attachVideoResilience === "function" && stageEl
        ? window.LinguaAudio.attachVideoResilience(video, stageEl, {
            showOnInitialLoad: true,
            slowThresholdMs: 5000,
            getRetrySrc: () => videoSrc,
            getTtsText: () => String(item.text_cn || item.title || "").trim(),
            fallbackNote: "Hanzi, Pinyin, English, and Myanmar subtitles remain readable while this reel loads."
          })
        : null;

    video.src = videoSrc;
    video._lpUserInitiatedPlay = true;
    if (reelResilience) reelResilience.setLoading();
    video.onloadeddata = () => {
      if (reelResilience) reelResilience.clear();
      if (statusEl) {
        statusEl.hidden = true;
        statusEl.textContent = "";
      }
    };
    video.onerror = () => {
      if (window.LinguaBackend && typeof window.LinguaBackend.tryNextMediaFallback === "function") {
        if (window.LinguaBackend.tryNextMediaFallback(video, rawVideoPath)) {
          video.play().catch(() => {});
          return;
        }
      }
      if (reelResilience) {
        reelResilience.setError("This reel video could not load on your connection.");
      }
      if (statusEl) {
        statusEl.hidden = false;
        statusEl.textContent = "Video unavailable right now — use Retry Video, Listen via Voice, or read the subtitles below.";
      }
    };
    if (reelFsBtn) {
      reelFsBtn.setAttribute("data-lp-video-target", "#reelModalVideo");
    }
    video.currentTime = 0;
    video.play().catch(() => {});
  }

  modal.classList.add("active");
  modal.setAttribute("aria-hidden", "false");
  document.body.style.overflow = "hidden";
}

function closeReelModalPlayer() {
  if (window.LinguaBackend && typeof window.LinguaBackend.closeVideoFullscreen === "function") {
    try { window.LinguaBackend.closeVideoFullscreen(); } catch (_) {}
  }
  const modal = document.getElementById("reelPlayerModal");
  const video = document.getElementById("reelModalVideo");
  const embed = document.getElementById("reelModalEmbed");
  const statusEl = document.getElementById("reelPlayerStatus");
  if (!modal) return;

  if (statusEl) {
    statusEl.hidden = true;
    statusEl.textContent = "";
  }

  if (embed) {
    embed.src = "about:blank";
    embed.remove();
  }

  if (video) {
    if (video._lpResilienceController && typeof video._lpResilienceController.destroy === "function") {
      video._lpResilienceController.destroy();
    }
    video.onerror = null;
    video.onloadeddata = null;
    video.pause();
    video.removeAttribute("src");
    video.load();
    video.hidden = false;
    video.style.display = "";
  }

  modal.classList.remove("active");
  modal.setAttribute("aria-hidden", "true");
  document.body.style.overflow = "";
}

function applySubtitleToggles() {
  const subCn = document.getElementById("reelSubCn");
  const subPinyin = document.getElementById("reelSubPinyin");
  const subEn = document.getElementById("reelSubEn");
  const subMy = document.getElementById("reelSubMy");

  if (subCn) subCn.style.display = subtitlePreferences.cn ? "block" : "none";
  if (subPinyin) subPinyin.style.display = subtitlePreferences.pinyin ? "block" : "none";
  if (subEn) subEn.style.display = subtitlePreferences.en ? "block" : "none";
  if (subMy) subMy.style.display = subtitlePreferences.my ? "block" : "none";

  document.querySelectorAll(".sub-chip").forEach(chip => {
    const lang = chip.dataset.lang;
    if (lang && typeof subtitlePreferences[lang] !== "undefined") {
      chip.classList.toggle("active", subtitlePreferences[lang]);
    }
  });
}

// Load Videos from Excel (Sheet: Videos in data/reels_stories.xlsx)
async function loadReelsAndStoriesWorkbook() {
  let loaded = false;
  const catConfigPromise = loadReelCategoriesFromConfig();

  // Strategy 1: Shared Excel Content Store (Newest of GitHub Excel, Cloudflare D1, and recent local save)
  if (window.LinguaContentStore && typeof window.LinguaContentStore.loadReelsWorkbook === "function") {
    try {
      const storeRes = await window.LinguaContentStore.loadReelsWorkbook();
      const src = String(storeRes?.source || "");
      const validSource =
        window.LinguaContentStore && typeof window.LinguaContentStore.isValidContentSource === "function"
          ? window.LinguaContentStore.isValidContentSource(src)
          : src.indexOf("cloudflare-d1") === 0 || ["local-draft", "xlsx", "json", "excel-ahead", "excel"].includes(src);
      if (storeRes && storeRes.sheets && Array.isArray(storeRes.sheets.Videos) && validSource) {
        allLoadedVideos = storeRes.sheets.Videos;
        loaded = true;
      }
    } catch (e) {
      console.warn("Content store note for reels_stories:", e);
    }
  }

  // Strategy 2: Direct Excel parsing via SheetJS (XLSX)
  if (!loaded && typeof XLSX !== "undefined") {
    try {
      const response = await fetch(`${REELS_EXCEL_FILE}?t=${Date.now()}`, { cache: "no-store" });
      if (response.ok) {
        const arrayBuffer = await response.arrayBuffer();
        const wb = XLSX.read(arrayBuffer, { type: "array" });
        if (wb && wb.SheetNames && wb.SheetNames.includes("Videos")) {
          allLoadedVideos = XLSX.utils.sheet_to_json(wb.Sheets["Videos"], { defval: "" });
          loaded = true;
        }
      }
    } catch (e) {
      console.warn("Client XLSX parse for reels_stories.xlsx note:", e);
    }
  }

  // Strategy 3: Static JSON file data/reels_stories.json
  if (!loaded) {
    try {
      const jsonRes = await fetch(`data/reels_stories.json?t=${Date.now()}`, { cache: "no-store" });
      const jsonCt = jsonRes && jsonRes.headers ? String(jsonRes.headers.get("content-type") || "") : "";
      if (jsonRes.ok && !/text\/html/i.test(jsonCt)) {
        const jsonData = await jsonRes.json();
        if (jsonData && jsonData.sheets && Array.isArray(jsonData.sheets.Videos)) {
          allLoadedVideos = jsonData.sheets.Videos;
          loaded = true;
        }
      }
    } catch (e) {
      console.warn("Static JSON fallback for reels_stories note:", e);
    }
  }

  // Strategy 4: Embedded Fallback Dataset (ONLY when every storage source failed to load)
  if (!loaded) {
    allLoadedVideos = FALLBACK_REELS_DATA;
    loaded = true;
  }

  await catConfigPromise;
  renderDynamicReelCategoryChips();
  renderFilteredReelsGrid();

  // Check URL parameters for deep linking
  handleUrlDeepLinking();
}

function handleUrlDeepLinking() {
  const urlParams = new URLSearchParams(window.location.search);
  const tabParam = urlParams.get("tab");
  const filterParam = urlParams.get("filter");
  const reelParam = urlParams.get("reel");

  const hasSwitcher = Boolean(document.getElementById("tabBtnStories") && document.getElementById("tabBtnReels"));
  if (hasSwitcher) {
    if (tabParam === "reels" || filterParam || reelParam || window.location.hash === "#reels") {
      switchStoriesReelsTab("reels", false);
    } else {
      switchStoriesReelsTab("stories", false);
    }
  }

  if (filterParam) {
    setReelCategoryFilter(filterParam, false);
  }

  if (reelParam) {
    const foundReel = allLoadedVideos.find(x => String(x.id).toLowerCase() === String(reelParam).toLowerCase());
    if (foundReel) {
      setTimeout(() => openReelModalPlayer(foundReel), 200);
    }
  }
}

function initStoriesAndReelsSystem() {
  if (!document.getElementById("reelsVideoGrid")) return;
  // Tab switch buttons (if switcher exists)
  const tabBtnStories = document.getElementById("tabBtnStories");
  const tabBtnReels = document.getElementById("tabBtnReels");

  if (tabBtnStories) {
    tabBtnStories.addEventListener("click", () => switchStoriesReelsTab("stories"));
  }
  if (tabBtnReels) {
    tabBtnReels.addEventListener("click", () => switchStoriesReelsTab("reels"));
  }

  // Category filter chips
  const chips = document.querySelectorAll("#reelsFilterChips .filter-chip, #reelsFilterChips .track-pill");
  chips.forEach(chip => {
    chip.addEventListener("click", () => {
      setReelCategoryFilter(chip.dataset.filter || "all");
    });
  });

  const resetBtn = document.getElementById("resetFilterBtn");
  if (resetBtn) {
    resetBtn.addEventListener("click", () => {
      setReelCategoryFilter("all");
    });
  }

  // Modal player event handlers
  const closeReelModalBtn = document.getElementById("closeReelModalBtn");
  const reelPlayerModal = document.getElementById("reelPlayerModal");
  const reelLikeBtn = document.getElementById("reelModalLikeBtn");
  const reelShareBtn = document.getElementById("reelModalShareBtn");
  const reelReplayBtn = document.getElementById("reelModalReplayBtn");
  const reelVideo = document.getElementById("reelModalVideo");

  if (closeReelModalBtn) {
    closeReelModalBtn.addEventListener("click", closeReelModalPlayer);
  }

  if (reelPlayerModal) {
    reelPlayerModal.addEventListener("click", (e) => {
      if (e.target === reelPlayerModal) {
        closeReelModalPlayer();
      }
    });
  }

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && reelPlayerModal && reelPlayerModal.classList.contains("active")) {
      closeReelModalPlayer();
    }
  });

  if (reelLikeBtn) {
    reelLikeBtn.addEventListener("click", () => {
      if (!currentActiveReelItem) return;
      const isFav = toggleReelFavorite(currentActiveReelItem.id);
      reelLikeBtn.classList.toggle("active", isFav);
      const icon = document.getElementById("reelModalLikeIcon");
      const label = document.getElementById("reelModalLikeLabel");
      if (icon) icon.textContent = isFav ? "❤️" : "🤍";
      if (label) label.textContent = isFav ? "Favorited" : "Favorite";

      // Also update any card in background
      const cardLike = document.querySelector(`#reel-card-${currentActiveReelItem.id} .btn-reel-like`);
      if (cardLike) {
        cardLike.classList.toggle("active", isFav);
        const heart = cardLike.querySelector(".like-heart");
        if (heart) heart.textContent = isFav ? "❤️" : "🤍";
      }

      showInAppReminderToast(
        isFav ? "Saved to Favorites ❤️" : "Removed from Favorites",
        `"${currentActiveReelItem.title}" updated in your collection.`
      );
    });
  }

  if (reelShareBtn) {
    reelShareBtn.addEventListener("click", () => {
      if (currentActiveReelItem) {
        shareReelItem(currentActiveReelItem);
      }
    });
  }

  if (reelReplayBtn) {
    reelReplayBtn.addEventListener("click", () => {
      const activeEmbed = document.getElementById("reelModalEmbed");
      if (activeEmbed) {
        const parsed =
          currentActiveReelItem &&
          window.LinguaBackend &&
          typeof window.LinguaBackend.parseExternalVideoSource === "function"
            ? window.LinguaBackend.parseExternalVideoSource(currentActiveReelItem.video_path || "")
            : null;
        const reloadUrl = (parsed && (parsed.autoplayEmbedUrl || parsed.embedUrl)) || activeEmbed.getAttribute("src") || "";
        if (reloadUrl) {
          activeEmbed.src = "about:blank";
          requestAnimationFrame(() => {
            activeEmbed.src = reloadUrl;
          });
        }
        return;
      }
      if (reelVideo) {
        reelVideo.currentTime = 0;
        reelVideo.play().catch(() => {});
      }
    });
  }

  // Subtitle Language toggle chips
  document.querySelectorAll(".sub-chip").forEach(chip => {
    chip.addEventListener("click", () => {
      const lang = chip.dataset.lang;
      if (lang && typeof subtitlePreferences[lang] !== "undefined") {
        subtitlePreferences[lang] = !subtitlePreferences[lang];
        applySubtitleToggles();
      }
    });
  });

  // Load workbook data
  loadReelsAndStoriesWorkbook();
}


/* =========================================================
   START
   ========================================================= */

document.addEventListener(
  "DOMContentLoaded",
  () => {
    setupThemeToggle();
    initializeMobileMenu();
    setupStoryCompletionModalListeners();
    updateHeaderStreakUI();
    setupStreakBadgeInteractions();
    updateUserLevelUI();
    setupUserLevelInteractions();
    setupReminderUI();
    startDailyReminderScheduler();
    loadStoryLesson();
    initStoriesAndReelsSystem();

    window.addEventListener("popstate", () => {
      if (!document.getElementById("storyCourseSidebar")) return;
      const targetId = getLessonId();
      if (cachedStoryWorkbook.loaded) {
        switchStory(targetId, false, true);
      } else {
        loadStoryLesson();
      }
    });

    window.addEventListener("linguapath-content-change", (e) => {
      const domain = e && e.detail ? e.detail.domain : "";
      if (!domain || domain === "stories") {
        cachedStoryWorkbook.loaded = false;
        loadStoryLesson();
      }
      if (!domain || domain === "reels") {
        if (document.getElementById("reelsVideoGrid")) {
          loadReelsAndStoriesWorkbook();
        }
      }
    });

    window.addEventListener("lingua-auth-change", () => {
      updateHeaderStreakUI();
      updateUserLevelUI();
      updateReminderBellUI();
      updateReminderGoalStatusUI();
      checkAndTriggerDailyReminder();
      if (currentLoadedLessonId) {
        updateStoryProgressUI(currentLoadedLessonId);
        renderStorySidebar(currentLoadedAllLessons, currentLoadedLessonId);
      }
      if (typeof refreshOpenStoryCompletionModal === "function") {
        refreshOpenStoryCompletionModal();
      }
      if (document.getElementById("reelsVideoGrid") && window.LinguaAuth && typeof window.LinguaAuth.getSiteConfig === "function") {
        const cfg = window.LinguaAuth.getSiteConfig();
        if (cfg && Array.isArray(cfg.reelCategories)) {
          loadedReelCategories = normalizeStudentReelCategories(cfg.reelCategories);
          renderDynamicReelCategoryChips();
          renderFilteredReelsGrid();
        }
      }
    });

    window.addEventListener("lingua-site-config-change", (e) => {
      const cfg = e && e.detail ? e.detail : null;
      if (document.getElementById("reelsVideoGrid") && cfg && Array.isArray(cfg.reelCategories)) {
        loadedReelCategories = normalizeStudentReelCategories(cfg.reelCategories);
        renderDynamicReelCategoryChips();
        renderFilteredReelsGrid();
      }
    });
  }
);