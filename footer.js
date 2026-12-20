/**
 * =========================================================
 * JIEDEEDU - SHARED FOOTER LOADER (footer.js)
 * Automatically loads and injects footer.html into all pages
 * Dynamically hydrates Contact Us fields from SiteConfig.
 * =========================================================
 */

(function () {
  'use strict';

  const FOOTER_SCRIPT_SRC =
    typeof document !== 'undefined' && document.currentScript && document.currentScript.src
      ? String(document.currentScript.src)
      : '';

  function resolveFooterAppUrl(relPath) {
    const clean = String(relPath || '').replace(/^\/+/, '');
    if (FOOTER_SCRIPT_SRC) {
      try {
        return new URL(clean, FOOTER_SCRIPT_SRC).href;
      } catch (_) {}
    }
    return '/' + clean;
  }

  const FALLBACK_FOOTER_HTML = `
  <footer class="site-footer">
    <div class="container footer-content">
      <div class="footer-brand">
        <div class="footer-logo has-custom-logo">
          <img src="assets/images/logo.jpeg" alt="JiedeEdu" class="footer-brand-logo-img" />
        </div>
        <div class="footer-brand-desc">
          <p>杰德浯玉 — 用短片、故事、词汇和互动游戏，轻松快乐学中文。</p>
          <p>Jiede Education — Learn Chinese step by step through short reels, stories, vocabulary, and interactive games.</p>
          <p>Jiede Education — တိုတောင်းသော ဗီဒီယိုများ၊ ပုံပြင်များ၊ ဝေါဟာရများနှင့် ဂိမ်းများဖြင့် တရုတ်စာကို လွယ်ကူပျော်ရွှင်စွာ လေ့လာပါ။</p>
        </div>
      </div>

      <div class="footer-links">
        <h4 class="footer-title">Navigation</h4>
        <a href="index.html#home">Home</a>
        <a href="story.html">Stories</a>
        <a href="reels.html">Reels</a>
        <a href="games.html">Games</a>
        <a href="subjects.html">Lessons</a>
      </div>

      <div class="footer-contact">
        <h4 class="footer-title">Contact Us</h4>
        <ul class="contact-list" style="list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 10px;">
          <li>
            <a href="mailto:jiedeedu@gmail.com" data-footer-contact="email-link" class="contact-item" style="display: flex; align-items: center; gap: 10px; color: inherit; text-decoration: none;">
              <span class="contact-icon" aria-hidden="true">✉️</span>
              <div class="contact-details">
                <span class="contact-label" style="display: block; font-size: 0.75rem; color: #64748b;">Email</span>
                <span class="contact-value" data-footer-contact="email-value" style="font-weight: 600; font-size: 0.9rem;">jiedeedu@gmail.com</span>
              </div>
            </a>
          </li>
          <li>
            <a href="tel:+959773914087" data-footer-contact="phone-link" class="contact-item" style="display: flex; align-items: center; gap: 10px; color: inherit; text-decoration: none;">
              <span class="contact-icon" aria-hidden="true">📞</span>
              <div class="contact-details">
                <span class="contact-label" style="display: block; font-size: 0.75rem; color: #64748b;">Phone (Myanmar)</span>
                <span class="contact-value" data-footer-contact="phone-value" style="font-weight: 600; font-size: 0.9rem;">+95 9 773 914 087</span>
              </div>
            </a>
          </li>
          <li>
            <a href="https://t.me/+959773914087" data-footer-contact="telegram-link" class="contact-item" title="Chat on Telegram" style="display: flex; align-items: center; gap: 10px; color: inherit; text-decoration: none;" target="_blank" rel="noopener">
              <span class="contact-icon" aria-hidden="true">✈️</span>
              <div class="contact-details">
                <span class="contact-label" style="display: block; font-size: 0.75rem; color: #64748b;">Telegram (Myanmar)</span>
                <span class="contact-value" data-footer-contact="telegram-value" style="font-weight: 600; font-size: 0.9rem;">+95 9 773 914 087</span>
              </div>
            </a>
          </li>
        </ul>
      </div>
    </div>

    <div class="footer-bottom">
      <div class="container">
        <p>© 2026 JiedeEdu. All rights reserved. Practical Chinese Learning.</p>
      </div>
    </div>
  </footer>
  `;

  function cleanTel(phone) {
    return String(phone || '').replace(/[^+\d]/g, '');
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

  function resolveFooterLogoUrl(url, updatedAt) {
    let clean = String(url || '').trim();
    if (!clean) return '';
    if (/^\/?public\/assets\/aistudio\//i.test(clean)) {
      clean = 'assets/images/logo.jpeg';
    }
    let resolved = window.LinguaBackend && typeof window.LinguaBackend.assetUrl === 'function'
      ? window.LinguaBackend.assetUrl(clean)
      : clean;
    if (!/\?/.test(resolved)) {
      const v = updatedAt || (window.LinguaAuth && window.LinguaAuth.getSiteConfig && window.LinguaAuth.getSiteConfig().updatedAt) || '';
      resolved += '?v=' + encodeURIComponent(v || '1');
    }
    return resolved;
  }

  const DEFAULT_FOOTER_LOGO_HTML = '<img src="assets/images/logo.jpeg" alt="JiedeEdu" class="footer-brand-logo-img" />';
  const DEFAULT_FOOTER_DESCRIPTION =
    '杰德浯玉 — 用短片、故事、词汇和互动游戏，轻松快乐学中文。\nJiede Education — Learn Chinese step by step through short reels, stories, vocabulary, and interactive games.\nJiede Education — တိုတောင်းသော ဗီဒီယိုများ၊ ပုံပြင်များ၊ ဝေါဟာရများနှင့် ဂိမ်းများဖြင့် တရုတ်စာကို လွယ်ကူပျော်ရွှင်စွာ လေ့လာပါ။';
  const DEFAULT_FOOTER_COPYRIGHT = '© 2026 JiedeEdu. All rights reserved. Practical Chinese Learning.';

  function hydrateFooterContact(cfg) {
    if (!cfg) return;
    const footer = document.querySelector('footer.site-footer');
    if (!footer) return;

    const footerLogoEl = footer.querySelector('.footer-logo');
    if (footerLogoEl) {
      const rawLogo = typeof cfg.siteLogoUrl === 'string' ? cfg.siteLogoUrl.trim() : '';
      if (!rawLogo) {
        footerLogoEl.classList.remove('has-custom-logo');
        footerLogoEl.innerHTML = DEFAULT_FOOTER_LOGO_HTML;
      } else {
        footerLogoEl.classList.add('has-custom-logo');
        footerLogoEl.innerHTML = '';
        const img = document.createElement('img');
        img.className = 'footer-brand-logo-img';
        img.alt = 'JiedeEdu';
        img.decoding = 'async';
        const version = (cfg && (cfg.updatedAt || cfg.updated_at)) || '1';
        const onFinalError = function () {
          footerLogoEl.classList.remove('has-custom-logo');
          footerLogoEl.innerHTML = DEFAULT_FOOTER_LOGO_HTML;
        };
        if (window.LinguaBackend && typeof window.LinguaBackend.attachMediaFallback === 'function') {
          window.LinguaBackend.attachMediaFallback(img, rawLogo, { version, onFinalError });
        } else {
          img.src = resolveFooterLogoUrl(rawLogo, version);
          img.onerror = onFinalError;
        }
        footerLogoEl.appendChild(img);
      }
    }

    const footerDescEl = footer.querySelector('.footer-brand-desc');
    if (footerDescEl) {
      const rawDesc =
        typeof cfg.footerDescription === 'string'
          ? cfg.footerDescription
          : DEFAULT_FOOTER_DESCRIPTION;
      const lines = rawDesc
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map(function (line) {
          return line.trim();
        })
        .filter(Boolean);
      footerDescEl.innerHTML = '';
      if (lines.length === 0) {
        footerDescEl.hidden = true;
      } else {
        footerDescEl.hidden = false;
        lines.forEach(function (line) {
          const p = document.createElement('p');
          p.textContent = line;
          footerDescEl.appendChild(p);
        });
      }
    }

    const footerBottomEl = footer.querySelector('.footer-bottom');
    const footerCopyEl = footer.querySelector('.footer-bottom p');
    if (footerCopyEl) {
      const copyText =
        typeof cfg.footerCopyright === 'string'
          ? cfg.footerCopyright.trim()
          : DEFAULT_FOOTER_COPYRIGHT;
      footerCopyEl.textContent = copyText;
      if (footerBottomEl) {
        footerBottomEl.hidden = !copyText;
      }
    }

    const email = String(cfg.contactEmail || 'jiedeedu@gmail.com').trim();
    const phone = String(cfg.contactPhone || '+95 9 773 914 087').trim();
    const telegram = String(cfg.contactTelegram || phone || cfg.contactViber || '+95 9 773 914 087').trim();

    const items = footer.querySelectorAll('.contact-list a.contact-item');
    const emailLink = footer.querySelector('[data-footer-contact="email-link"]') || items[0];
    const phoneLink = footer.querySelector('[data-footer-contact="phone-link"]') || items[1];
    const telegramLink = footer.querySelector('[data-footer-contact="telegram-link"]') || items[2];

    if (emailLink) {
      emailLink.setAttribute('href', `mailto:${email}`);
      const valEl = emailLink.querySelector('.contact-value');
      if (valEl) valEl.textContent = email;
    }
    if (phoneLink) {
      const tel = cleanTel(phone) || '+959773914087';
      phoneLink.setAttribute('href', `tel:${tel}`);
      const valEl = phoneLink.querySelector('.contact-value');
      if (valEl) valEl.textContent = phone;
    }
    if (telegramLink) {
      telegramLink.setAttribute('href', buildTelegramHref(telegram));
      const valEl = telegramLink.querySelector('.contact-value');
      if (valEl) valEl.textContent = telegram;
    }
  }

  async function resolveAndHydrateFooter() {
    if (window.LinguaBackend && typeof window.LinguaBackend.getCachedSiteConfig === 'function') {
      const cached = window.LinguaBackend.getCachedSiteConfig();
      if (cached) hydrateFooterContact(cached);
    } else if (window.LinguaAuth && typeof window.LinguaAuth.getSiteConfig === 'function') {
      hydrateFooterContact(window.LinguaAuth.getSiteConfig());
    }
    if (window.LinguaBackend && typeof window.LinguaBackend.loadSiteConfigFast === 'function') {
      try {
        const cfg = await window.LinguaBackend.loadSiteConfigFast();
        if (cfg) hydrateFooterContact(cfg);
        return;
      } catch (_) {}
    }
    try {
      const res = await fetch(resolveFooterAppUrl('data/site-config.json'), { cache: 'no-cache' });
      const ct = res && res.headers ? String(res.headers.get('content-type') || '') : '';
      if (res && res.ok && !/text\/html/i.test(ct)) {
        const cfg = await res.json();
        if (cfg && typeof cfg === 'object') hydrateFooterContact(cfg);
      }
    } catch (_) {}
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('lingua-site-config-change', function (e) {
      if (e && e.detail) hydrateFooterContact(e.detail);
    });
  }

  async function injectFooter() {
    let htmlContent = FALLBACK_FOOTER_HTML;
    try {
      const res = await fetch(resolveFooterAppUrl('footer.html?v=excel62'), { cache: 'no-cache' });
      if (res.ok) {
        const text = await res.text();
        if (text && text.trim().startsWith('<footer')) {
          htmlContent = text;
        }
      }
    } catch (e) {
      console.warn('Footer fetch note (using fallback):', e);
    }

    const container = document.getElementById('sharedFooter');
    if (container) {
      container.innerHTML = htmlContent;
    } else {
      const existing = document.querySelector('footer.site-footer');
      if (existing) {
        existing.outerHTML = htmlContent;
      } else {
        document.body.insertAdjacentHTML('beforeend', htmlContent);
      }
    }

    resolveAndHydrateFooter();
  }

  window.addEventListener('lingua-site-config-change', function (e) {
    hydrateFooterContact(e.detail);
  });

  window.addEventListener('lingua-auth-change', function (e) {
    if (e.detail && e.detail.siteConfig) {
      hydrateFooterContact(e.detail.siteConfig);
    }
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', injectFooter);
  } else {
    injectFooter();
  }
})();
