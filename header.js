/**
 * =========================================================
 * JIEDEEDU - SHARED HEADER LOADER & THEME CONTROLLER (header.js)
 * Automatically loads and injects header.html into all pages
 * Provides unified, bulletproof Dark/Light Mode toggle & navigation
 * =========================================================
 */

(function () {
  'use strict';

  const HEADER_SCRIPT_SRC =
    typeof document !== 'undefined' && document.currentScript && document.currentScript.src
      ? String(document.currentScript.src)
      : '';

  function resolveHeaderAppUrl(relPath) {
    const clean = String(relPath || '').replace(/^\/+/, '');
    if (HEADER_SCRIPT_SRC) {
      try {
        return new URL(clean, HEADER_SCRIPT_SRC).href;
      } catch (_) {}
    }
    return '/' + clean;
  }

  // --- Theme Management ---
  function getStoredTheme() {
    try {
      const saved = localStorage.getItem('linguapath_theme') || localStorage.getItem('theme');
      if (saved === 'dark' || saved === 'light') return saved;
      const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
      return prefersDark ? 'dark' : 'light';
    } catch (e) {
      return 'light';
    }
  }

  function setStoredTheme(theme) {
    try {
      localStorage.setItem('linguapath_theme', theme);
      localStorage.setItem('theme', theme);
    } catch (e) {}
  }

  function updateThemeButtonUI(theme) {
    const isDark = theme === 'dark';
    const buttons = document.querySelectorAll('#themeToggleBtn, #mobileThemeToggleBtn, .theme-toggle-btn');
    buttons.forEach(btn => {
      btn.setAttribute('aria-label', isDark ? 'Switch to light mode' : 'Switch to dark mode');
      btn.setAttribute('title', isDark ? 'Switch to light mode (Press to toggle)' : 'Switch to dark mode (Press to toggle)');
      btn.setAttribute('aria-checked', isDark ? 'true' : 'false');
      btn.setAttribute('aria-pressed', isDark ? 'true' : 'false');
      const srText = btn.querySelector('.sr-only');
      if (srText) {
        srText.textContent = isDark ? 'Switch to light mode' : 'Switch to dark mode';
      }
    });

    const mobileStatus = document.getElementById('mobileThemeStatusText');
    if (mobileStatus) {
      mobileStatus.textContent = isDark ? 'Dark Mode (Active)' : 'Light Mode (Active)';
    }

    const liveRegion = document.getElementById('themeLiveRegion');
    if (liveRegion) {
      liveRegion.textContent = isDark ? 'Dark mode enabled' : 'Light mode enabled';
    }
  }

  function applyTheme(theme, save = true) {
    const validTheme = (theme === 'dark') ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', validTheme);
    if (save) {
      setStoredTheme(validTheme);
    }
    updateThemeButtonUI(validTheme);
    window.dispatchEvent(new CustomEvent('themechange', { detail: { theme: validTheme } }));
  }

  function toggleTheme() {
    const current = document.documentElement.getAttribute('data-theme') || getStoredTheme();
    const next = current === 'dark' ? 'light' : 'dark';
    applyTheme(next, true);
  }

  // Cross-tab theme synchronization
  window.addEventListener('storage', function (e) {
    if (e.key === 'linguapath_theme' || e.key === 'theme') {
      if (e.newValue === 'dark' || e.newValue === 'light') {
        applyTheme(e.newValue, false);
      }
    }
  });

  // Expose global theme functions
  window.toggleLinguaTheme = toggleTheme;
  window.setLinguaTheme = applyTheme;
  window.getLinguaTheme = getStoredTheme;

  // Apply initial theme immediately to prevent white flashes
  applyTheme(getStoredTheme(), false);

  // --- Mobile Menu Drawer ---
  function isMenuOpen() {
    const mainNav = document.getElementById('mainNav') || document.querySelector('.main-nav');
    if (!mainNav) return false;
    return mainNav.classList.contains('active') || mainNav.classList.contains('is-open') || mainNav.classList.contains('open');
  }

  function openMobileMenu() {
    const mainNav = document.getElementById('mainNav') || document.querySelector('.main-nav');
    const menuBtn = document.getElementById('menuToggle') || document.querySelector('.menu-toggle');
    if (!mainNav) return;
    mainNav.classList.add('active', 'is-open', 'open');
    mainNav.setAttribute('aria-hidden', 'false');
    if (menuBtn) {
      menuBtn.setAttribute('aria-expanded', 'true');
      menuBtn.classList.add('active', 'is-open', 'open');
    }
    document.body.classList.add('menu-open');
  }

  function closeMobileMenu() {
    const mainNav = document.getElementById('mainNav') || document.querySelector('.main-nav');
    const menuBtn = document.getElementById('menuToggle') || document.querySelector('.menu-toggle');
    if (mainNav) {
      mainNav.classList.remove('active', 'is-open', 'open');
      mainNav.setAttribute('aria-hidden', 'true');
    }
    if (menuBtn) {
      menuBtn.setAttribute('aria-expanded', 'false');
      menuBtn.classList.remove('active', 'is-open', 'open');
    }
    document.body.classList.remove('menu-open');
  }

  function toggleMobileMenu() {
    if (isMenuOpen()) {
      closeMobileMenu();
    } else {
      openMobileMenu();
    }
  }

  // Expose global menu helpers
  window.toggleLinguaMenu = toggleMobileMenu;
  window.openLinguaMenu = openMobileMenu;
  window.closeLinguaMenu = closeMobileMenu;
  window.isLinguaMenuOpen = isMenuOpen;

  // --- Global Event Delegation (Works reliably across all pages and dynamic injections) ---
  document.addEventListener('click', function (e) {
    const themeBtn = e.target.closest('#themeToggleBtn, .theme-toggle-btn');
    if (themeBtn) {
      e.preventDefault();
      e.stopPropagation();
      toggleTheme();
      return;
    }

    const menuBtn = e.target.closest('#menuToggle, .menu-toggle');
    if (menuBtn) {
      e.preventDefault();
      e.stopPropagation();
      toggleMobileMenu();
      return;
    }

    const closeBtn = e.target.closest('#hideMenuCloseBtn, .hide-menu-close-btn');
    if (closeBtn) {
      e.preventDefault();
      e.stopPropagation();
      closeMobileMenu();
      return;
    }

    const streakBadge = e.target.closest('#dailyStreakBadge, .streak-badge');
    if (streakBadge) {
      streakBadge.classList.toggle('show-tooltip');
      return;
    }

    const levelBadge = e.target.closest('#userLevelBadge, .level-badge');
    if (levelBadge) {
      levelBadge.classList.toggle('show-tooltip');
      return;
    }

    // Close menu when clicking navigation link inside mainNav
    const navLink = e.target.closest('#mainNav a, .main-nav a');
    if (navLink) {
      closeMobileMenu();
      return;
    }

    // Close tooltips when clicking elsewhere
    if (!e.target.closest('#dailyStreakBadge, .streak-badge')) {
      document.querySelectorAll('#dailyStreakBadge, .streak-badge').forEach(b => b.classList.remove('show-tooltip'));
    }
    if (!e.target.closest('#userLevelBadge, .level-badge')) {
      document.querySelectorAll('#userLevelBadge, .level-badge').forEach(b => b.classList.remove('show-tooltip'));
    }

    // Close menu when clicking outside mainNav
    if (isMenuOpen()) {
      const mainNav = document.getElementById('mainNav') || document.querySelector('.main-nav');
      if (mainNav && !mainNav.contains(e.target) && !e.target.closest('#menuToggle, .menu-toggle')) {
        closeMobileMenu();
      }
    }
  });

  // Close menu on Escape key
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && isMenuOpen()) {
      closeMobileMenu();
      const menuBtn = document.getElementById('menuToggle') || document.querySelector('.menu-toggle');
      if (menuBtn) menuBtn.focus();
    }
  });

  // Listen to OS system color scheme changes if user hasn't explicitly set one
  try {
    if (window.matchMedia) {
      window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', e => {
        const hasManualSetting = localStorage.getItem('linguapath_theme') || localStorage.getItem('theme');
        if (!hasManualSetting) {
          applyTheme(e.matches ? 'dark' : 'light', false);
        }
      });
    }
  } catch (err) {}

  // Fallback Header Template
  const FALLBACK_HEADER_HTML = `
  <header class="site-header">
    <div class="container nav-container">
      <a href="index.html" class="logo has-custom-logo">
        <img src="assets/images/logo.jpeg" alt="JiedeEdu" class="site-brand-logo-img" />
      </a>

      <nav class="desktop-nav" aria-label="Main Navigation">
        <a href="index.html" class="nav-link">Home</a>
        <a href="story.html" class="nav-link">Stories</a>
        <a href="reels.html" class="nav-link">Reels</a>
        <a href="games.html" class="nav-link">Games</a>
        <a href="lessons.html" class="nav-link">Lessons</a>
      </nav>

      <div class="nav-actions">
        <button
          type="button"
          class="theme-toggle-btn"
          id="themeToggleBtn"
          role="switch"
          aria-checked="false"
          aria-label="Switch to dark mode"
          title="Switch to dark mode (Press to toggle)"
        >
          <span class="theme-icon theme-icon-moon" aria-hidden="true">🌙</span>
          <span class="theme-icon theme-icon-sun" aria-hidden="true">☀️</span>
          <span class="sr-only" id="themeToggleSrText">Switch to dark mode</span>
        </button>

        <a
          href="teacher.html"
          class="header-teacher-btn"
          id="headerTeacherBtn"
          hidden
          title="Open Teacher Presentation Portal"
        >
          <span aria-hidden="true">🎓</span>
          <span>Teacher Portal</span>
        </a>

        <a
          href="admin.html"
          class="header-admin-btn"
          id="headerAdminBtn"
          hidden
          title="Open Admin CMS Portal"
        >
          <span aria-hidden="true">⚙️</span>
          <span>Admin Portal</span>
        </a>

        <button
          type="button"
          class="account-header-btn"
          id="headerAccountBtn"
          aria-label="Sign in or register account"
          title="Account, Profile &amp; Membership"
        >
          <span class="account-avatar-badge account-avatar-guest" aria-hidden="true">👤</span>
          <span class="account-btn-label">Sign In</span>
        </button>

        <button
          class="menu-toggle"
          id="menuToggle"
          type="button"
          aria-label="Toggle menu and learning tools"
          aria-expanded="false"
          title="Menu & Learning Tools"
        >
          <span class="menu-toggle-icon" aria-hidden="true">☰</span>
          <span class="menu-toggle-label">Menu</span>
        </button>
      </div>
    </div>

    <nav class="main-nav" id="mainNav" aria-label="Menu and learning tools">
      <div class="hide-menu-header">
        <div class="hide-menu-header-top">
          <span class="hide-menu-title">Menu & Learning Hub</span>
          <button type="button" class="hide-menu-close-btn" id="hideMenuCloseBtn" aria-label="Close menu" title="Close menu">✕</button>
        </div>
        <span class="hide-menu-subtitle">Your progress & study tools</span>
      </div>

      <div class="hide-menu-nav-links">
        <a href="index.html" class="hide-menu-link">
          <span class="menu-link-icon" aria-hidden="true">🏠</span>
          <span class="hide-menu-link-text">Home</span>
        </a>
        <a href="story.html" class="hide-menu-link">
          <span class="menu-link-icon" aria-hidden="true">📖</span>
          <span class="hide-menu-link-text">Stories</span>
          <span class="hide-menu-tag">Read</span>
        </a>
        <a href="reels.html" class="hide-menu-link">
          <span class="menu-link-icon" aria-hidden="true">🎬</span>
          <span class="hide-menu-link-text">Reels</span>
          <span class="hide-menu-tag">Watch</span>
        </a>
        <a href="games.html" class="hide-menu-link">
          <span class="menu-link-icon" aria-hidden="true">🎮</span>
          <span class="hide-menu-link-text">Interactive Games</span>
          <span class="hide-menu-tag">Play</span>
        </a>
        <a href="lessons.html" class="hide-menu-link">
          <span class="menu-link-icon" aria-hidden="true">📚</span>
          <span class="hide-menu-link-text">Lessons</span>
        </a>
        <a href="teacher.html" class="hide-menu-link hide-menu-teacher-link" id="mobileTeacherLink" hidden>
          <span class="menu-link-icon" aria-hidden="true">🎓</span>
          <span class="hide-menu-link-text">Teacher Portal</span>
          <span class="hide-menu-tag">Teach</span>
        </a>
        <a href="admin.html" class="hide-menu-link hide-menu-admin-link" id="mobileAdminLink" hidden>
          <span class="menu-link-icon" aria-hidden="true">⚙️</span>
          <span class="hide-menu-link-text">Admin Portal</span>
          <span class="hide-menu-tag">Manage</span>
        </a>
      </div>

      <div class="hide-menu-divider" aria-hidden="true"></div>

      <div class="hide-menu-tools">
        <div class="hide-menu-section-label">Account &amp; Membership</div>
        <button type="button" class="hide-menu-account-btn" id="mobileAccountBtn">
          <span class="hide-menu-theme-icon" aria-hidden="true">👤</span>
          <div class="hide-menu-theme-text">
            <strong class="hide-menu-theme-title">Profile &amp; Membership</strong>
            <span class="hide-menu-theme-status" id="mobileAccountSubtext">Sign in, register &amp; manage membership</span>
          </div>
          <span class="hide-menu-tag">Open</span>
        </button>

        <div class="hide-menu-section-label">Appearance</div>
        <div class="hide-menu-theme-row">
          <div class="hide-menu-theme-info">
            <span class="hide-menu-theme-icon" aria-hidden="true">🎨</span>
            <div class="hide-menu-theme-text">
              <strong class="hide-menu-theme-title">Theme Mode</strong>
              <span class="hide-menu-theme-status" id="mobileThemeStatusText">Light Mode (Active)</span>
            </div>
          </div>
          <button
            type="button"
            class="theme-toggle-btn mobile-theme-toggle-btn"
            id="mobileThemeToggleBtn"
            role="switch"
            aria-checked="false"
            aria-label="Switch to dark mode"
            title="Switch to dark mode (Press to toggle)"
          >
            <span class="theme-icon theme-icon-moon" aria-hidden="true">🌙</span>
            <span class="theme-icon theme-icon-sun" aria-hidden="true">☀️</span>
            <span class="sr-only">Switch to dark mode</span>
          </button>
        </div>

        <div id="hideMenuMemberTools" hidden>
          <div class="hide-menu-section-label">Your Daily Streak</div>
          <div
            class="streak-badge hide-menu-streak-card"
            id="dailyStreakBadge"
            role="status"
            aria-label="Daily Streak Counter"
            tabindex="0"
            title="Daily Learning Streak: Click for info"
          >
            <span class="streak-flame" aria-hidden="true">🔥</span>
            <div class="hide-menu-card-body">
              <div class="streak-text-wrap">
                <span class="streak-count" id="dailyStreakCount">0</span>
                <span class="streak-label">Daily Streak</span>
              </div>
              <span class="hide-menu-card-sub" id="streakTooltipDesc">Complete a lesson today to start your streak!</span>
            </div>
            <div class="streak-tooltip" id="streakTooltip">
              <strong id="streakTooltipTitle">Daily Streak: 0 days</strong>
              <p>Complete any lesson each day to build your streak!</p>
            </div>
          </div>

          <div class="hide-menu-section-label">Your Learning Rank</div>
          <div
            class="level-badge rank-novice hide-menu-level-card"
            id="userLevelBadge"
            role="status"
            aria-label="User Level: Novice (Level 1)"
            tabindex="0"
            title="User Learning Level: Novice"
          >
            <span class="level-icon" id="userLevelIcon" aria-hidden="true">🌱</span>
            <div class="hide-menu-card-body">
              <div class="level-text-wrap">
                <span class="level-rank" id="userLevelRank">Novice</span>
                <span class="level-label" id="userLevelSubtitle">Lvl 1</span>
              </div>
              <span class="hide-menu-card-sub" id="levelProgressText">0 / 1 completed</span>
            </div>
            <div class="level-tooltip" id="levelTooltip">
              <div class="level-tooltip-header">
                <strong id="levelTooltipTitle">🌱 Novice (Level 1)</strong>
                <span class="level-tooltip-chinese" id="levelTooltipChinese">初学者</span>
              </div>
              <p id="levelTooltipDesc">Complete 1 lesson to achieve Scholar rank!</p>
              <div class="level-progress-bar-wrap">
                <div class="level-progress-bar" id="levelProgressBar" style="width: 0%;"></div>
              </div>
              <div class="level-progress-footer">
                <span id="levelNextRank">Next: Scholar</span>
              </div>
            </div>
          </div>

          <div class="hide-menu-section-label">Daily Reminder</div>
          <div class="hide-menu-reminder-wrap">
            <button
              type="button"
              class="reminder-bell-btn"
              id="reminderBellBtn"
              aria-label="Daily Lesson Reminder"
              title="Daily Lesson Reminder: Get prompted to complete a lesson"
            >
              <span class="bell-icon" aria-hidden="true">🔔</span>
              <span class="reminder-status-dot" id="reminderStatusDot" aria-hidden="true"></span>
            </button>
            <div class="hide-menu-reminder-text">
              <strong class="hide-menu-reminder-title">Daily Practice Alarm</strong>
              <span class="hide-menu-reminder-sub">Click bell to configure time</span>
            </div>
          </div>
        </div>
      </div>
    </nav>
    <div id="themeLiveRegion" class="sr-only" aria-live="polite"></div>
  </header>
  `;

  async function injectHeader() {
    const container = document.getElementById('sharedHeader');
    // Render immediate fallback if container is currently empty to avoid any delay
    if (container && (!container.innerHTML || !container.innerHTML.trim())) {
      container.innerHTML = FALLBACK_HEADER_HTML;
      highlightActiveNavLink();
      updateThemeButtonUI(document.documentElement.getAttribute('data-theme') || getStoredTheme());
    }

    let htmlContent = FALLBACK_HEADER_HTML;
    try {
      const res = await fetch(resolveHeaderAppUrl('header.html?t=' + Date.now()));
      if (res.ok) {
        const text = await res.text();
        if (text && text.trim().includes('<header')) {
          htmlContent = text;
        }
      }
    } catch (e) {
      // Use fallback
    }

    if (container) {
      container.innerHTML = htmlContent;
    } else {
      const existing = document.querySelector('header.site-header');
      if (existing) {
        existing.outerHTML = htmlContent;
      } else {
        document.body.insertAdjacentHTML('afterbegin', htmlContent);
      }
    }

    // Highlight active link matching the current page
    highlightActiveNavLink();

    // Sync theme UI on injected button
    updateThemeButtonUI(document.documentElement.getAttribute('data-theme') || getStoredTheme());

    // Sync visibility of login-gated member menu items (Daily Streak, Learning Rank, Daily Reminder)
    syncMemberMenuVisibility();

    // Ensure Account Auth & Account UI scripts are loaded on every page
    ensureAuthScriptsLoaded();

    // Notify listeners (such as auth-ui.js) that header buttons exist in DOM
    window.dispatchEvent(new CustomEvent('lingua-header-ready'));
    if (window.LinguaAuthUI && typeof window.LinguaAuthUI.updateHeaderAccountUI === 'function') {
      window.LinguaAuthUI.updateHeaderAccountUI();
    }

    // Hydrate custom logo lockup if configured
    resolveAndHydrateHeaderLogo();

    // Update scroll elevation
    handleHeaderScroll();
  }

  function resolveLogoAssetUrl(url, updatedAt) {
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

  const DEFAULT_HEADER_LOGO_HTML = '<img src="assets/images/logo.jpeg" alt="JiedeEdu" class="site-brand-logo-img" />';

  function hydrateHeaderLogo(cfg) {
    const logoLink = document.querySelector('.site-header .logo');
    if (!logoLink) return;
    const rawUrl = cfg && typeof cfg.siteLogoUrl === 'string' ? cfg.siteLogoUrl.trim() : '';
    if (!rawUrl) {
      logoLink.classList.remove('has-custom-logo');
      logoLink.innerHTML = DEFAULT_HEADER_LOGO_HTML;
      return;
    }
    const version = (cfg && (cfg.updatedAt || cfg.updated_at)) || '1';
    logoLink.classList.add('has-custom-logo');
    logoLink.innerHTML = '';
    const img = document.createElement('img');
    img.className = 'site-brand-logo-img';
    img.alt = 'JiedeEdu';
    img.decoding = 'async';
    const onFinalError = function () {
      logoLink.classList.remove('has-custom-logo');
      logoLink.innerHTML = DEFAULT_HEADER_LOGO_HTML;
    };
    if (window.LinguaBackend && typeof window.LinguaBackend.attachMediaFallback === 'function') {
      window.LinguaBackend.attachMediaFallback(img, rawUrl, { version, onFinalError });
    } else {
      img.src = resolveLogoAssetUrl(rawUrl, version);
      img.onerror = onFinalError;
    }
    logoLink.appendChild(img);
  }

  async function resolveAndHydrateHeaderLogo() {
    if (window.LinguaBackend && typeof window.LinguaBackend.getCachedSiteConfig === 'function') {
      const cached = window.LinguaBackend.getCachedSiteConfig();
      if (cached) hydrateHeaderLogo(cached);
    } else if (window.LinguaAuth && typeof window.LinguaAuth.getSiteConfig === 'function') {
      hydrateHeaderLogo(window.LinguaAuth.getSiteConfig());
    }
    if (window.LinguaBackend && typeof window.LinguaBackend.loadSiteConfigFast === 'function') {
      try {
        const cfg = await window.LinguaBackend.loadSiteConfigFast();
        if (cfg) hydrateHeaderLogo(cfg);
        return;
      } catch (_) {}
    }
    try {
      const res = await fetch(resolveHeaderAppUrl('data/site-config.json'), { cache: 'no-cache' });
      const ct = res && res.headers ? String(res.headers.get('content-type') || '') : '';
      if (res && res.ok && !/text\/html/i.test(ct)) {
        const cfg = await res.json();
        if (cfg && typeof cfg === 'object') hydrateHeaderLogo(cfg);
      }
    } catch (_) {}
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('lingua-site-config-change', function (e) {
      if (e && e.detail) {
        hydrateHeaderLogo(e.detail);
      } else if (window.LinguaAuth && typeof window.LinguaAuth.getSiteConfig === 'function') {
        hydrateHeaderLogo(window.LinguaAuth.getSiteConfig());
      }
    });
  }

  function syncMemberMenuVisibility(stateOverride) {
    const authState = stateOverride || (window.LinguaAuth ? window.LinguaAuth.getState() : null);
    const accStatusRaw = String(authState?.profile?.accountStatus ?? authState?.user?.accountStatus ?? 'active').trim().toLowerCase();
    const isAccountActive = accStatusRaw !== 'inactive' && accStatusRaw !== 'disabled' && accStatusRaw !== 'suspended';
    const isSignedIn = Boolean(authState && authState.user && isAccountActive);
    const isAdmin = Boolean(isSignedIn && authState.isAdmin);
    const isTeacher = Boolean(
      isSignedIn &&
        (isAdmin ||
          authState.isTeacher ||
          authState.user?.role === 'teacher' ||
          authState.profile?.role === 'teacher')
    );

    const memberTools = document.getElementById('hideMenuMemberTools');
    if (memberTools) {
      memberTools.hidden = !isSignedIn;
      if (!isSignedIn) {
        document.querySelectorAll('#dailyStreakBadge, #userLevelBadge').forEach(b => b.classList.remove('show-tooltip'));
      }
    }

    const headerTeacherBtn = document.getElementById('headerTeacherBtn');
    if (headerTeacherBtn) {
      headerTeacherBtn.hidden = !isTeacher;
    }

    const mobileTeacherLink = document.getElementById('mobileTeacherLink');
    if (mobileTeacherLink) {
      mobileTeacherLink.hidden = !isTeacher;
    }

    const headerAdminBtn = document.getElementById('headerAdminBtn');
    if (headerAdminBtn) {
      headerAdminBtn.hidden = !isAdmin;
    }

    const mobileAdminLink = document.getElementById('mobileAdminLink');
    if (mobileAdminLink) {
      mobileAdminLink.hidden = !isAdmin;
    }
  }

  window.addEventListener('lingua-auth-change', function (e) {
    syncMemberMenuVisibility(e.detail);
    if (e.detail && e.detail.siteConfig) {
      hydrateHeaderLogo(e.detail.siteConfig);
    }
  });

  window.addEventListener('pageshow', function (e) {
    if (e && e.persisted) {
      syncMemberMenuVisibility();
    }
  });

  window.addEventListener('lingua-site-config-change', function (e) {
    hydrateHeaderLogo(e.detail);
  });

  function ensureAuthScriptsLoaded() {
    const loadAuthUi = () => {
      if (!window.LinguaAuthUI && !document.querySelector('script[src*="auth-ui.js"]')) {
        const s3 = document.createElement('script');
        s3.src = resolveHeaderAppUrl('auth-ui.js?v=excel72');
        s3.defer = true;
        document.body.appendChild(s3);
      }
    };
    const loadFastAuth = () => {
      if (!window.__linguaFastAuthInstalled && !document.querySelector('script[src*="fast-auth.js"]')) {
        const s2 = document.createElement('script');
        s2.src = resolveHeaderAppUrl('fast-auth.js?v=excel66');
        s2.defer = true;
        s2.onload = loadAuthUi;
        s2.onerror = loadAuthUi;
        document.body.appendChild(s2);
      } else {
        loadAuthUi();
      }
    };
    if (!window.LinguaAuth && !document.querySelector('script[src*="vendor/firebase-app.js"]')) {
      const s1 = document.createElement('script');
      s1.src = resolveHeaderAppUrl('vendor/firebase-app.js?v=excel77');
      s1.defer = true;
      s1.onload = loadFastAuth;
      document.body.appendChild(s1);
    } else {
      loadFastAuth();
    }
  }

  // Active navigation link highlighter with bold colored text & dot indicator support
  function highlightActiveNavLink() {
    try {
      const pathname = window.location.pathname || '';
      const segments = pathname.split('/').filter(Boolean);
      let currentFile = (segments.pop() || 'index.html').toLowerCase().split('?')[0].split('#')[0];

      if (!currentFile || currentFile === '' || currentFile === 'index') {
        currentFile = 'index.html';
      }

      const navLinks = document.querySelectorAll('.desktop-nav .nav-link, .hide-menu-nav-links .hide-menu-link');
      navLinks.forEach(link => {
        link.classList.remove('active');
        link.removeAttribute('aria-current');

        const href = (link.getAttribute('href') || '').toLowerCase().trim();
        if (!href) return;

        const hrefParts = href.split('/').filter(Boolean);
        const linkFile = (hrefParts.pop() || '').split('?')[0].split('#')[0];

        let isMatch = false;

        // Exact file match
        if (linkFile === currentFile) {
          isMatch = true;
        }
        // Home match
        else if ((currentFile === 'index.html' || currentFile === '') && (linkFile === 'index.html' || linkFile === '' || href === '/')) {
          isMatch = true;
        }
        // Lessons matching (covers lessons.html, lessons-adult.html, lessons-kids.html)
        else if (currentFile.startsWith('lesson') && linkFile.startsWith('lesson')) {
          isMatch = true;
        }
        // Games matching (covers games.html, games-embed.html)
        else if (currentFile.startsWith('game') && linkFile.startsWith('game')) {
          isMatch = true;
        }
        // Stories matching (covers story.html)
        else if (currentFile.startsWith('story') && linkFile.startsWith('story')) {
          isMatch = true;
        }
        // Reels matching (covers reels.html)
        else if (currentFile.startsWith('reel') && linkFile.startsWith('reel')) {
          isMatch = true;
        }
        // Teacher Portal matching (covers teacher.html)
        else if (currentFile.startsWith('teacher') && linkFile.startsWith('teacher')) {
          isMatch = true;
        }

        if (isMatch) {
          link.classList.add('active');
          link.setAttribute('aria-current', 'page');
        }
      });
    } catch (err) {
      console.warn('JiedeEdu: Error highlighting active navigation link', err);
    }
  }

  // Expose active nav highlight helper
  window.highlightLinguaActiveNav = highlightActiveNavLink;

  // Header scroll state tracker for sticky navbar elevation
  function handleHeaderScroll() {
    const isScrolled = window.scrollY > 8;
    const headerEl = document.querySelector('.site-header');
    const sharedContainer = document.getElementById('sharedHeader');
    if (headerEl) {
      headerEl.classList.toggle('is-scrolled', isScrolled);
    }
    if (sharedContainer) {
      sharedContainer.classList.toggle('is-scrolled', isScrolled);
    }
  }

  window.addEventListener('scroll', handleHeaderScroll, { passive: true });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      highlightActiveNavLink();
      injectHeader();
    });
  } else {
    highlightActiveNavLink();
    injectHeader();
  }
})();
