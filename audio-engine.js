/**
 * =========================================================
 * JIEDEEDU - AUDIO ENGINE, MEDIA RESILIENCE & iOS SAFARI UNLOCKER (audio-engine.js)
 * High-performance audio playback, Web Audio tone synthesis,
 * slow-network buffering/retry/TTS fallback controllers for video & audio,
 * and iOS Safari autoplay restriction unlocker.
 * =========================================================
 */

(function () {
  'use strict';

  let sharedAudioCtx = null;
  let isUnlocked = false;
  const audioCache = new Map();
  let activeAudioEl = null;
  let activeEndCallback = null;
  let activePlaybackToken = 0;
  let activeStallTimer = null;

  function escapeAudioHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // Initialize or retrieve singleton AudioContext
  function getAudioContext() {
    if (!sharedAudioCtx) {
      const AudioCtxClass = window.AudioContext || window.webkitAudioContext;
      if (AudioCtxClass) {
        sharedAudioCtx = new AudioCtxClass();
      }
    }
    if (sharedAudioCtx && sharedAudioCtx.state === 'suspended') {
      sharedAudioCtx.resume().catch(() => {});
    }
    return sharedAudioCtx;
  }

  // Unlock iOS Safari Web Audio & HTMLAudioElement on first user interaction
  function unlockAudio() {
    if (isUnlocked) return;

    try {
      const ctx = getAudioContext();
      if (ctx) {
        const buffer = ctx.createBuffer(1, 1, 22050);
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(ctx.destination);
        source.start(0);

        if (ctx.state === 'suspended') {
          ctx.resume().catch(() => {});
        }
      }

      if (window.speechSynthesis && typeof window.SpeechSynthesisUtterance !== 'undefined') {
        const warmUtterance = new SpeechSynthesisUtterance('');
        warmUtterance.volume = 0;
        window.speechSynthesis.speak(warmUtterance);
      }

      isUnlocked = true;
    } catch (e) {
      console.warn('Audio unlock note:', e);
    }
  }

  ['touchstart', 'touchend', 'pointerdown', 'mousedown', 'keydown'].forEach((evt) => {
    window.addEventListener(evt, unlockAudio, { once: true, passive: true });
  });

  function clearActiveStallTimer() {
    if (activeStallTimer) {
      clearTimeout(activeStallTimer);
      activeStallTimer = null;
    }
  }

  function stopAllPlayback() {
    activePlaybackToken++;
    clearActiveStallTimer();
    if (activeAudioEl) {
      try {
        activeAudioEl.onended = null;
        activeAudioEl.onerror = null;
        activeAudioEl.onplaying = null;
        activeAudioEl.pause();
        activeAudioEl.currentTime = 0;
      } catch (_) {}
      activeAudioEl = null;
    }
    if (typeof window !== 'undefined' && window.speechSynthesis) {
      try {
        window.speechSynthesis.cancel();
      } catch (_) {}
    }
    if (typeof activeEndCallback === 'function') {
      const cb = activeEndCallback;
      activeEndCallback = null;
      try {
        cb();
      } catch (_) {}
    }
  }

  // Pre-buffer audio file into cache
  function prebufferAudio(url) {
    if (!url || audioCache.has(url)) return;
    try {
      const audio = new Audio();
      audio.preload = 'metadata';
      audio.src = url;
      audioCache.set(url, audio);
    } catch (_) {}
  }

  // Play audio file with loading indicator, slow-network stall timeout, and instant fallback to Mandarin TTS
  function playAudioFile(url, textFallback = '', onPlay = null, onEnd = null, opts = null) {
    unlockAudio();
    stopAllPlayback();

    const options = opts && typeof opts === 'object' ? opts : {};
    const onLoading = typeof options.onLoading === 'function' ? options.onLoading : null;
    const onFallback = typeof options.onFallback === 'function' ? options.onFallback : null;
    const slowTimeoutMs = Number(options.slowTimeoutMs) > 0 ? Number(options.slowTimeoutMs) : 4500;
    const rawPlaybackRate = Number(options.playbackRate);
    const cleanPlaybackRate =
      Number.isFinite(rawPlaybackRate) && rawPlaybackRate > 0 ? Math.max(0.4, Math.min(2.0, rawPlaybackRate)) : 1.0;
    const token = activePlaybackToken;

    let finished = false;
    const finishOnce = () => {
      if (finished || token !== activePlaybackToken) return;
      finished = true;
      clearActiveStallTimer();
      if (onEnd) onEnd();
    };

    const triggerTtsFallback = (reason) => {
      if (finished || token !== activePlaybackToken) return;
      clearActiveStallTimer();
      if (activeAudioEl) {
        try {
          activeAudioEl.onended = null;
          activeAudioEl.onerror = null;
          activeAudioEl.onplaying = null;
          activeAudioEl.pause();
        } catch (_) {}
        activeAudioEl = null;
      }
      if (url) {
        audioCache.delete(url);
      }
      if (textFallback) {
        if (onFallback) onFallback(reason || 'tts');
        speakChinese(
          textFallback,
          () => {
            if (token === activePlaybackToken && onPlay) onPlay('tts');
          },
          finishOnce,
          cleanPlaybackRate
        );
      } else {
        if (onFallback) onFallback('unavailable');
        finishOnce();
      }
    };

    if (url) {
      try {
        let audio = audioCache.get(url);
        if (audio && audio.error) {
          audioCache.delete(url);
          audio = null;
        }
        if (!audio) {
          audio = new Audio();
          audio.preload = 'auto';
          audio.src = url;
          audioCache.set(url, audio);
        } else {
          try {
            audio.currentTime = 0;
          } catch (_) {}
        }

        try {
          audio.playbackRate = cleanPlaybackRate;
        } catch (_) {}

        activeAudioEl = audio;
        let hasStartedPlaying = false;

        if (audio.readyState < 3 && onLoading) {
          onLoading();
        }

        audio.onplaying = () => {
          if (token !== activePlaybackToken || finished) return;
          hasStartedPlaying = true;
          clearActiveStallTimer();
          if (onPlay) onPlay('audio');
        };

        audio.onended = () => {
          if (token !== activePlaybackToken) return;
          activeAudioEl = null;
          finishOnce();
        };

        audio.onerror = () => {
          if (token !== activePlaybackToken || finished) return;
          if (window.LinguaBackend && typeof window.LinguaBackend.tryNextMediaFallback === 'function') {
            if (window.LinguaBackend.tryNextMediaFallback(audio, url)) {
              audio.play().catch(() => triggerTtsFallback('error'));
              return;
            }
          }
          triggerTtsFallback('error');
        };

        // Guard against slow / stalled network hanging silently without throwing
        clearActiveStallTimer();
        activeStallTimer = setTimeout(() => {
          if (token !== activePlaybackToken || finished || hasStartedPlaying) return;
          if (audio.readyState < 3 || audio.paused) {
            triggerTtsFallback('slow');
          }
        }, slowTimeoutMs);

        const playPromise = audio.play();
        if (playPromise !== undefined) {
          playPromise
            .then(() => {
              if (token !== activePlaybackToken || finished) return;
              if (!hasStartedPlaying && audio.readyState >= 2) {
                hasStartedPlaying = true;
                clearActiveStallTimer();
                if (onPlay) onPlay('audio');
              }
            })
            .catch(() => {
              triggerTtsFallback('error');
            });
          return;
        }

        if (onPlay) onPlay('audio');
        return;
      } catch (_) {
        triggerTtsFallback('error');
        return;
      }
    }

    if (textFallback) {
      speakChinese(
        textFallback,
        () => {
          if (token === activePlaybackToken && onPlay) onPlay('tts');
        },
        finishOnce,
        cleanPlaybackRate
      );
    } else {
      finishOnce();
    }
  }

  function speakWithBrowserFallback(text, onStart, finishOnce, rate, token) {
    if (token !== activePlaybackToken) return false;
    if (!text || typeof window === 'undefined' || !window.speechSynthesis || typeof window.SpeechSynthesisUtterance === 'undefined') {
      finishOnce();
      return false;
    }
    try {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = 'zh-CN';
      utterance.rate = rate;

      const voices = window.speechSynthesis.getVoices();
      const zhVoice = voices.find((v) => v.lang && (v.lang === 'zh-CN' || v.lang.startsWith('zh')));
      if (zhVoice) {
        utterance.voice = zhVoice;
      }

      utterance.onstart = () => {
        if (token === activePlaybackToken && typeof onStart === 'function') onStart();
      };
      utterance.onend = finishOnce;
      utterance.onerror = finishOnce;

      window.speechSynthesis.speak(utterance);
      return true;
    } catch (_) {
      finishOnce();
      return false;
    }
  }

  // Chinese Mandarin Text-to-Speech synthesis fallback via browser speechSynthesis
  function speakChinese(text, onStart = null, onEnd = null, rate = 0.92) {
    const cleanText = String(text || '').replace(/\s+/g, ' ').trim();
    if (!cleanText || typeof window === 'undefined') {
      if (typeof onEnd === 'function') onEnd();
      return false;
    }

    unlockAudio();
    stopAllPlayback();

    const numRate = Number(rate);
    const cleanRate = Number.isFinite(numRate) ? Math.max(0.6, Math.min(1.4, numRate)) : 0.92;
    const token = activePlaybackToken;

    let ended = false;
    const finishOnce = () => {
      if (ended) return;
      ended = true;
      if (activeEndCallback === finishOnce) activeEndCallback = null;
      if (typeof onEnd === 'function') onEnd();
    };
    activeEndCallback = finishOnce;

    return speakWithBrowserFallback(cleanText, onStart, finishOnce, cleanRate, token);
  }

  function resetTtsState() {
    audioCache.clear();
  }

  // Unified slow-network video buffering, retry, and Mandarin TTS/text fallback controller
  function attachVideoResilience(videoEl, stageEl, options) {
    if (!videoEl || !stageEl) return null;

    if (videoEl._lpResilienceController && typeof videoEl._lpResilienceController.destroy === 'function') {
      videoEl._lpResilienceController.destroy();
    }

    const opts = options && typeof options === 'object' ? options : {};
    const slowThresholdMs = Number(opts.slowThresholdMs) > 0 ? Number(opts.slowThresholdMs) : 5000;
    const getTtsText = typeof opts.getTtsText === 'function' ? opts.getTtsText : () => '';
    const getRetrySrc = typeof opts.getRetrySrc === 'function' ? opts.getRetrySrc : null;
    const onRetryCallback = typeof opts.onRetry === 'function' ? opts.onRetry : null;
    const secondaryActionLabel = String(opts.secondaryActionLabel || '').trim();
    const onSecondaryAction = typeof opts.onSecondaryAction === 'function' ? opts.onSecondaryAction : null;
    const fallbackNote = String(
      opts.fallbackNote || 'Text, Pinyin, and translations remain readable below while video loads.'
    );

    stageEl.classList.add('lp-has-resilience-stage');

    let overlay = stageEl.querySelector('.lp-media-resilience-overlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.className = 'lp-media-resilience-overlay';
      overlay.setAttribute('aria-live', 'polite');
      overlay.setAttribute('aria-hidden', 'true');
      stageEl.appendChild(overlay);
    }

    let state = 'idle'; // 'idle' | 'loading' | 'slow' | 'error'
    let slowTimer = null;
    let isSpeakingFallback = false;
    let destroyed = false;

    const clearSlowTimer = () => {
      if (slowTimer) {
        clearTimeout(slowTimer);
        slowTimer = null;
      }
    };

    const stopFallbackSpeech = () => {
      if (isSpeakingFallback) {
        isSpeakingFallback = false;
        if (typeof window !== 'undefined' && window.speechSynthesis) {
          try {
            window.speechSynthesis.cancel();
          } catch (_) {}
        }
      }
    };

    const renderOverlay = (customMessage) => {
      if (destroyed) return;
      if (state === 'idle') {
        overlay.classList.remove('is-visible', 'is-slow', 'is-error');
        overlay.setAttribute('aria-hidden', 'true');
        overlay.innerHTML = '';
        return;
      }

      const ttsText = String(getTtsText() || '').trim();
      const isError = state === 'error';
      const isSlow = state === 'slow';

      overlay.classList.add('is-visible');
      overlay.classList.toggle('is-slow', isSlow);
      overlay.classList.toggle('is-error', isError);
      overlay.setAttribute('aria-hidden', 'false');

      const headline = isError
        ? customMessage || 'Video could not load on this connection.'
        : isSlow
        ? 'Slow network detected — still buffering…'
        : 'Loading video…';

      const subtext = isError || isSlow ? fallbackNote : '';

      const actionsHtml =
        isError || isSlow
          ? `
            <div class="lp-media-resilience-actions">
              <button type="button" class="lp-media-resilience-btn is-primary" data-lp-resilience-retry>
                ↻ Retry Video
              </button>
              ${
                ttsText
                  ? `<button type="button" class="lp-media-resilience-btn" data-lp-resilience-tts>
                       ${isSpeakingFallback ? '⏹ Stop Voice' : '🔊 Listen via Voice'}
                     </button>`
                  : ''
              }
              ${
                secondaryActionLabel && onSecondaryAction
                  ? `<button type="button" class="lp-media-resilience-btn" data-lp-resilience-secondary>
                       ${escapeAudioHtml(secondaryActionLabel)}
                     </button>`
                  : ''
              }
            </div>
          `
          : '';

      overlay.innerHTML = `
        <div class="lp-media-resilience-card">
          ${
            isError
              ? '<div class="lp-media-resilience-icon" aria-hidden="true">⚠️</div>'
              : '<div class="lp-video-spinner" role="progressbar" aria-label="Loading video"></div>'
          }
          <div class="lp-media-resilience-title">${escapeAudioHtml(headline)}</div>
          ${subtext ? `<p class="lp-media-resilience-note">${escapeAudioHtml(subtext)}</p>` : ''}
          ${actionsHtml}
        </div>
      `;

      const retryBtn = overlay.querySelector('[data-lp-resilience-retry]');
      if (retryBtn) {
        retryBtn.onclick = (e) => {
          e.preventDefault();
          e.stopPropagation();
          controller.retry();
        };
      }

      const ttsBtn = overlay.querySelector('[data-lp-resilience-tts]');
      if (ttsBtn) {
        ttsBtn.onclick = (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (isSpeakingFallback) {
            stopFallbackSpeech();
            renderOverlay(customMessage);
            return;
          }
          const latestText = String(getTtsText() || '').trim();
          if (!latestText) return;
          isSpeakingFallback = true;
          renderOverlay(customMessage);
          speakChinese(
            latestText,
            () => {},
            () => {
              isSpeakingFallback = false;
              if (!destroyed && state !== 'idle') {
                renderOverlay(customMessage);
              }
            },
            0.86
          );
        };
      }

      const secBtn = overlay.querySelector('[data-lp-resilience-secondary]');
      if (secBtn && onSecondaryAction) {
        secBtn.onclick = (e) => {
          e.preventDefault();
          e.stopPropagation();
          onSecondaryAction();
        };
      }
    };

    const startLoading = () => {
      if (destroyed) return;
      if (videoEl.hidden || videoEl.style.display === 'none') return;
      state = 'loading';
      renderOverlay();
      clearSlowTimer();
      slowTimer = setTimeout(() => {
        if (destroyed || state !== 'loading') return;
        if (videoEl.readyState < 3 || videoEl.paused) {
          state = 'slow';
          renderOverlay();
        }
      }, slowThresholdMs);
    };

    const clear = () => {
      clearSlowTimer();
      stopFallbackSpeech();
      state = 'idle';
      renderOverlay();
    };

    const setError = (message) => {
      clearSlowTimer();
      state = 'error';
      renderOverlay(message || 'Video could not be loaded right now.');
    };

    const retry = () => {
      if (destroyed) return;
      stopFallbackSpeech();
      if (videoEl.dataset) {
        delete videoEl.dataset.lpMediaExhausted;
        delete videoEl.dataset.lpFallbackIdx;
      }
      if (window.LinguaBackend && typeof window.LinguaBackend.resetMediaFallbackState === 'function') {
        window.LinguaBackend.resetMediaFallbackState(videoEl);
      }

      startLoading();

      if (onRetryCallback) {
        onRetryCallback();
        return;
      }

      const targetSrc = getRetrySrc ? getRetrySrc() : videoEl.currentSrc || videoEl.getAttribute('src') || '';
      if (targetSrc) {
        const sep = targetSrc.includes('?') ? '&' : '?';
        const cleanSrc = targetSrc.replace(/([?&])_lpRetry=\d+/g, '').replace(/[?&]$/, '');
        const retryUrl = /^https?:|^\//i.test(cleanSrc) || cleanSrc.startsWith('assets/')
          ? `${cleanSrc}${cleanSrc.includes('?') ? '&' : '?'}_lpRetry=${Date.now()}`
          : `${targetSrc}${sep}_lpRetry=${Date.now()}`;
        try {
          videoEl.preload = 'auto';
          videoEl.src = retryUrl;
          videoEl.load();
          videoEl.play().catch(() => {});
        } catch (_) {}
      } else {
        try {
          videoEl.load();
          videoEl.play().catch(() => {});
        } catch (_) {}
      }
    };

    const onLoadStart = () => {
      if (!videoEl.paused || videoEl._lpUserInitiatedPlay || opts.showOnInitialLoad) {
        if (videoEl.readyState < 2) startLoading();
      }
    };
    const onPlay = () => {
      videoEl._lpUserInitiatedPlay = true;
      if (videoEl.readyState < 2) startLoading();
    };
    const onWaiting = () => {
      if ((!videoEl.paused || videoEl._lpUserInitiatedPlay) && videoEl.readyState < 3) {
        startLoading();
      }
    };
    const onStalled = () => {
      if ((!videoEl.paused || videoEl._lpUserInitiatedPlay) && videoEl.readyState < 2) {
        startLoading();
      }
    };
    const onSeeking = () => {
      if (videoEl.readyState < 2) startLoading();
    };
    const onReady = () => {
      if (videoEl.readyState >= 2) clear();
    };
    const onPlaying = () => {
      clear();
    };
    const onTimeUpdate = () => {
      if (videoEl.currentTime > 0 && !videoEl.paused && state !== 'idle') {
        clear();
      }
    };
    const onPause = () => {
      if (videoEl.readyState >= 2 && state !== 'error') {
        clear();
      }
    };
    const onEnded = () => {
      clear();
    };

    const listeners = [
      ['loadstart', onLoadStart],
      ['play', onPlay],
      ['waiting', onWaiting],
      ['stalled', onStalled],
      ['seeking', onSeeking],
      ['loadeddata', onReady],
      ['canplay', onReady],
      ['canplaythrough', onReady],
      ['playing', onPlaying],
      ['timeupdate', onTimeUpdate],
      ['pause', onPause],
      ['ended', onEnded]
    ];

    listeners.forEach(([ev, fn]) => videoEl.addEventListener(ev, fn));

    const controller = {
      getState: () => state,
      setLoading: startLoading,
      setError,
      clear,
      retry,
      destroy: () => {
        destroyed = true;
        clearSlowTimer();
        stopFallbackSpeech();
        listeners.forEach(([ev, fn]) => videoEl.removeEventListener(ev, fn));
        overlay.classList.remove('is-visible', 'is-slow', 'is-error');
        overlay.setAttribute('aria-hidden', 'true');
        overlay.innerHTML = '';
        if (videoEl._lpResilienceController === controller) {
          delete videoEl._lpResilienceController;
        }
      }
    };

    videoEl._lpResilienceController = controller;
    return controller;
  }

  // Enhance native inline <audio controls> elements (e.g. Listening quizzes) with loading, retry, and TTS fallback
  function enhanceInlineAudioPlayers(container) {
    if (!container || typeof container.querySelectorAll !== 'function') return;
    const audios = container.querySelectorAll('audio');
    audios.forEach((audioEl) => {
      if (audioEl.dataset.lpAudioResilienceBound === '1') return;
      audioEl.dataset.lpAudioResilienceBound = '1';

      const wrap = document.createElement('div');
      wrap.className = 'lp-inline-audio-fallback';
      wrap.hidden = true;

      const statusSpan = document.createElement('span');
      statusSpan.className = 'lp-inline-audio-status';
      wrap.appendChild(statusSpan);

      const retryBtn = document.createElement('button');
      retryBtn.type = 'button';
      retryBtn.className = 'lp-inline-audio-btn';
      retryBtn.textContent = '↻ Retry Audio';
      wrap.appendChild(retryBtn);

      const ttsText = String(audioEl.dataset.ttsText || audioEl.getAttribute('data-tts-text') || '').trim();
      let ttsBtn = null;
      if (ttsText) {
        ttsBtn = document.createElement('button');
        ttsBtn.type = 'button';
        ttsBtn.className = 'lp-inline-audio-btn';
        ttsBtn.textContent = '🔊 Voice Fallback';
        ttsBtn.onclick = () => {
          ttsBtn.textContent = '🔊 Speaking…';
          speakChinese(
            ttsText,
            () => {},
            () => {
              ttsBtn.textContent = '🔊 Voice Fallback';
            }
          );
        };
        wrap.appendChild(ttsBtn);
      }

      if (audioEl.parentNode) {
        audioEl.parentNode.insertBefore(wrap, audioEl.nextSibling);
      }

      let slowTimer = null;
      const clearTimer = () => {
        if (slowTimer) {
          clearTimeout(slowTimer);
          slowTimer = null;
        }
      };

      const showBar = (msg, isErr) => {
        statusSpan.textContent = msg;
        wrap.classList.toggle('is-error', Boolean(isErr));
        wrap.hidden = false;
      };
      const hideBar = () => {
        clearTimer();
        wrap.hidden = true;
        wrap.classList.remove('is-error');
      };

      const scheduleSlowHint = () => {
        clearTimer();
        slowTimer = setTimeout(() => {
          if (audioEl.readyState < 3 && !audioEl.ended) {
            showBar('Slow network — audio still loading…', false);
          }
        }, 3500);
      };

      retryBtn.onclick = () => {
        if (audioEl.dataset) {
          delete audioEl.dataset.lpMediaExhausted;
          delete audioEl.dataset.lpFallbackIdx;
        }
        const curSrc = audioEl.getAttribute('src') || audioEl.currentSrc || '';
        if (curSrc) {
          const clean = curSrc.replace(/([?&])_lpRetry=\d+/g, '').replace(/[?&]$/, '');
          audioEl.src = `${clean}${clean.includes('?') ? '&' : '?'}_lpRetry=${Date.now()}`;
        }
        showBar('Retrying audio…', false);
        try {
          audioEl.load();
          audioEl.play().catch(() => {});
        } catch (_) {}
        scheduleSlowHint();
      };

      audioEl.addEventListener('play', () => {
        if (audioEl.readyState < 3) {
          showBar('Loading audio…', false);
          scheduleSlowHint();
        }
      });
      audioEl.addEventListener('waiting', () => {
        showBar('Buffering audio…', false);
        scheduleSlowHint();
      });
      audioEl.addEventListener('stalled', () => {
        showBar('Slow network — audio stalled.', false);
      });
      audioEl.addEventListener('playing', hideBar);
      audioEl.addEventListener('canplay', hideBar);
      audioEl.addEventListener('error', () => {
        clearTimer();
        // Wait briefly in case LinguaBackend fallback swaps src synchronously
        setTimeout(() => {
          if (audioEl.error || audioEl.dataset.lpMediaExhausted === '1') {
            showBar('Audio clip could not load.', true);
          }
        }, 180);
      });
    });
  }

  // High-fidelity Mandarin Tone Synthesizer (Web Audio API pitch contours)
  function playMandarinTone(toneNumber, duration = 0.45) {
    unlockAudio();
    const ctx = getAudioContext();
    if (!ctx) return;

    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'sine';

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.exponentialRampToValueAtTime(0.35, now + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.001, now + duration);

      const tone = parseInt(toneNumber, 10) || 1;

      switch (tone) {
        case 1:
          osc.frequency.setValueAtTime(360, now);
          osc.frequency.linearRampToValueAtTime(365, now + duration);
          break;
        case 2:
          osc.frequency.setValueAtTime(270, now);
          osc.frequency.exponentialRampToValueAtTime(370, now + duration);
          break;
        case 3:
          osc.frequency.setValueAtTime(260, now);
          osc.frequency.exponentialRampToValueAtTime(195, now + duration * 0.45);
          osc.frequency.exponentialRampToValueAtTime(330, now + duration);
          break;
        case 4:
          osc.frequency.setValueAtTime(390, now);
          osc.frequency.exponentialRampToValueAtTime(190, now + duration);
          break;
        default:
          osc.frequency.setValueAtTime(280, now);
          osc.frequency.linearRampToValueAtTime(250, now + duration * 0.5);
          break;
      }

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start(now);
      osc.stop(now + duration + 0.05);
    } catch (e) {
      console.warn('Tone synth error:', e);
    }
  }

  // Pleasant success / chime feedback sound
  function playChime(isSuccess = true) {
    unlockAudio();
    const ctx = getAudioContext();
    if (!ctx) return;

    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'triangle';

      if (isSuccess) {
        osc.frequency.setValueAtTime(587.33, now);
        osc.frequency.exponentialRampToValueAtTime(880.0, now + 0.12);
        gain.gain.setValueAtTime(0.001, now);
        gain.gain.exponentialRampToValueAtTime(0.28, now + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.4);
        osc.stop(now + 0.42);
      } else {
        osc.frequency.setValueAtTime(240, now);
        osc.frequency.exponentialRampToValueAtTime(160, now + 0.18);
        gain.gain.setValueAtTime(0.001, now);
        gain.gain.exponentialRampToValueAtTime(0.22, now + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
        osc.stop(now + 0.32);
      }

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
    } catch (_) {}
  }

  // Expose to window for all scripts
  window.LinguaAudio = {
    unlock: unlockAudio,
    stop: stopAllPlayback,
    playFile: playAudioFile,
    speak: speakChinese,
    resetTtsState: resetTtsState,
    playTone: playMandarinTone,
    playChime: playChime,
    prebuffer: prebufferAudio,
    attachVideoResilience: attachVideoResilience,
    enhanceInlineAudioPlayers: enhanceInlineAudioPlayers,
    getAudioContext: getAudioContext
  };
})();
