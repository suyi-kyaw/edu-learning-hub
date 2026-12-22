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

  // --- Theme Management (System / Light / Dark) ---
  function getBrowserPreferredTheme() {
    try {
      const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
      return prefersDark ? 'dark' : 'light';
    } catch (e) {
      return 'light';
    }
  }

  function getThemePreference() {
    try {
      const saved = String(localStorage.getItem('linguapath_theme') || localStorage.getItem('theme') || '').trim().toLowerCase();
      if (saved === 'dark' || saved === 'light' || saved === 'system') return saved;
      return 'system';
    } catch (e) {
      return 'system';
    }
  }

  function resolveEffectiveTheme(pref) {
    const mode = pref || getThemePreference();
    if (mode === 'dark' || mode === 'light') return mode;
    return getBrowserPreferredTheme();
  }

  function getStoredTheme() {
    return resolveEffectiveTheme(getThemePreference());
  }

  function setStoredTheme(pref) {
    const validPref = (pref === 'dark' || pref === 'light' || pref === 'system') ? pref : 'system';
    try {
      localStorage.setItem('linguapath_theme', validPref);
      localStorage.setItem('theme', validPref);
    } catch (e) {}
  }

  function updateThemeButtonUI(theme, prefOverride) {
    const pref = prefOverride || getThemePreference();
    const isSystem = pref === 'system';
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
      mobileStatus.textContent = isSystem
        ? (isDark ? 'System · Dark Mode' : 'System · Light Mode')
        : (isDark ? 'Dark Mode (Active)' : 'Light Mode (Active)');
    }

    const dropStatus = document.getElementById('accountDropThemeStatus');
    if (dropStatus) {
      dropStatus.textContent = isSystem
        ? (isDark ? 'System (Dark)' : 'System (Light)')
        : (isDark ? 'Dark Mode' : 'Light Mode');
    }

    const authThemeStatus = document.getElementById('authModalThemeStatus');
    if (authThemeStatus) {
      authThemeStatus.textContent = isSystem
        ? (isDark ? 'System (Dark)' : 'System (Light)')
        : (isDark ? 'Dark Mode' : 'Light Mode');
    }

    const liveRegion = document.getElementById('themeLiveRegion');
    if (liveRegion) {
      liveRegion.textContent = isSystem
        ? `Following browser theme (${isDark ? 'dark' : 'light'} mode)`
        : (isDark ? 'Dark mode enabled' : 'Light mode enabled');
    }
  }

  function applyTheme(theme, save = true, prefOverride = null) {
    const validTheme = (theme === 'dark') ? 'dark' : 'light';
    const prefToSave = prefOverride || (save ? validTheme : getThemePreference());
    document.documentElement.setAttribute('data-theme', validTheme);
    if (save) {
      setStoredTheme(prefToSave);
    }
    updateThemeButtonUI(validTheme, prefToSave);
    window.dispatchEvent(new CustomEvent('themechange', { detail: { theme: validTheme, preference: prefToSave } }));
  }

  function setThemePreference(pref) {
    const validPref = (pref === 'dark' || pref === 'light' || pref === 'system') ? pref : 'system';
    const effective = resolveEffectiveTheme(validPref);
    applyTheme(effective, true, validPref);
  }

  function toggleTheme() {
    const current = document.documentElement.getAttribute('data-theme') || getStoredTheme();
    const next = current === 'dark' ? 'light' : 'dark';
    setThemePreference(next);
  }

  // Cross-tab theme synchronization
  window.addEventListener('storage', function (e) {
    if (e.key === 'linguapath_theme' || e.key === 'theme') {
      if (e.newValue === 'dark' || e.newValue === 'light') {
        applyTheme(e.newValue, false, e.newValue);
      } else if (e.newValue === 'system' || e.newValue === null || e.newValue === '') {
        applyTheme(getBrowserPreferredTheme(), false, 'system');
      }
    }
  });

  // Expose global theme functions
  window.toggleLinguaTheme = toggleTheme;
  window.setLinguaTheme = applyTheme;
  window.getLinguaTheme = getStoredTheme;
  window.getLinguaThemePreference = getThemePreference;
  window.setLinguaThemeMode = setThemePreference;

  // Apply initial theme immediately to prevent white flashes
  applyTheme(getStoredTheme(), false, getThemePreference());

  // --- Class Notification Dropdown Menu ---
  function isNotifMenuOpen() {
    const drop = document.getElementById('notifDropdownMenu');
    return Boolean(drop && !drop.hidden);
  }

  function openNotifMenu() {
    const drop = document.getElementById('notifDropdownMenu');
    const btn = document.getElementById('headerNotifBtn');
    if (!drop) return;
    closeMobileMenu();
    closeAccountMenu();
    drop.hidden = false;
    if (btn) btn.setAttribute('aria-expanded', 'true');
  }

  function closeNotifMenu() {
    const drop = document.getElementById('notifDropdownMenu');
    const btn = document.getElementById('headerNotifBtn');
    if (drop) drop.hidden = true;
    if (btn) btn.setAttribute('aria-expanded', 'false');
  }

  function toggleNotifMenu() {
    if (isNotifMenuOpen()) {
      closeNotifMenu();
    } else {
      openNotifMenu();
    }
  }

  window.openLinguaNotifMenu = openNotifMenu;
  window.closeLinguaNotifMenu = closeNotifMenu;
  window.toggleLinguaNotifMenu = toggleNotifMenu;
  window.isLinguaNotifMenuOpen = isNotifMenuOpen;

  // --- Account Dropdown Menu ---
  function isAccountMenuOpen() {
    const drop = document.getElementById('accountDropdownMenu');
    return Boolean(drop && !drop.hidden);
  }

  function openAccountMenu() {
    const drop = document.getElementById('accountDropdownMenu');
    const btn = document.getElementById('headerAccountBtn');
    if (!drop) return;
    closeMobileMenu();
    closeNotifMenu();
    drop.hidden = false;
    if (btn) btn.setAttribute('aria-expanded', 'true');
  }

  function closeAccountMenu() {
    const drop = document.getElementById('accountDropdownMenu');
    const btn = document.getElementById('headerAccountBtn');
    if (drop) drop.hidden = true;
    if (btn) btn.setAttribute('aria-expanded', 'false');
  }

  function toggleAccountMenu() {
    if (isAccountMenuOpen()) {
      closeAccountMenu();
    } else {
      openAccountMenu();
    }
  }

  window.openLinguaAccountMenu = openAccountMenu;
  window.closeLinguaAccountMenu = closeAccountMenu;
  window.toggleLinguaAccountMenu = toggleAccountMenu;
  window.isLinguaAccountMenuOpen = isAccountMenuOpen;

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
    closeAccountMenu();
    closeNotifMenu();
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
    const themeBtn = e.target.closest('#themeToggleBtn, #mobileThemeToggleBtn, #accountDropThemeBtn, #authModalThemeBtn, .theme-toggle-btn');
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

    // Toggle notification bell dropdown
    const notifBtn = e.target.closest('#headerNotifBtn');
    if (notifBtn) {
      e.preventDefault();
      e.stopPropagation();
      toggleNotifMenu();
      return;
    }

    // Close notification dropdown when clicking a navigation link inside it
    const notifLink = e.target.closest('#notifDropdownMenu a');
    if (notifLink) {
      closeNotifMenu();
      return;
    }

    // Close account dropdown when clicking navigation link inside it
    const dropLink = e.target.closest('#accountDropdownMenu a');
    if (dropLink) {
      closeAccountMenu();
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

    // Close notification dropdown when clicking outside
    if (isNotifMenuOpen()) {
      const wrap = document.getElementById('notifMenuWrap');
      if (wrap && !wrap.contains(e.target)) {
        closeNotifMenu();
      }
    }

    // Close account dropdown when clicking outside
    if (isAccountMenuOpen()) {
      const wrap = document.getElementById('accountMenuWrap');
      if (wrap && !wrap.contains(e.target)) {
        closeAccountMenu();
      }
    }
  });

  // Close menus on Escape key
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      if (isNotifMenuOpen()) {
        closeNotifMenu();
        const notifBtn = document.getElementById('headerNotifBtn');
        if (notifBtn) notifBtn.focus();
      } else if (isAccountMenuOpen()) {
        closeAccountMenu();
        const accBtn = document.getElementById('headerAccountBtn');
        if (accBtn) accBtn.focus();
      } else if (isMenuOpen()) {
        closeMobileMenu();
        const menuBtn = document.getElementById('menuToggle') || document.querySelector('.menu-toggle');
        if (menuBtn) menuBtn.focus();
      }
    }
  });

  // Listen to OS system color scheme changes when Theme Mode is set to System
  try {
    if (window.matchMedia) {
      window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', e => {
        if (getThemePreference() === 'system') {
          applyTheme(e.matches ? 'dark' : 'light', false, 'system');
        }
      });
    }
  } catch (err) {}

  // Fallback Header Template (Synced with header.html)
  const FALLBACK_HEADER_HTML = `
  <header class="site-header" data-nav-tier="full">
    <div class="container nav-container">
      <a href="index.html" class="logo has-custom-logo">
        <img src="assets/images/logo.jpeg" alt="JiedeEdu" class="site-brand-logo-img" />
      </a>

      <nav class="desktop-nav" aria-label="Main Navigation">
        <a href="index.html" class="nav-link nav-link-primary" data-nav-priority="core">Home</a>
        <a href="story.html" class="nav-link nav-link-secondary" data-nav-priority="secondary">Stories</a>
        <a href="reels.html" class="nav-link nav-link-secondary" data-nav-priority="secondary">Reels</a>
        <a href="games.html" class="nav-link nav-link-secondary" data-nav-priority="secondary">Games</a>
        <a href="subjects.html" class="nav-link nav-link-primary" data-nav-priority="core">Lessons</a>
      </nav>

      <div class="nav-actions">
        <div class="notif-menu-wrap" id="notifMenuWrap" hidden>
          <button
            type="button"
            class="notif-header-btn"
            id="headerNotifBtn"
            aria-label="Class notifications"
            aria-haspopup="menu"
            aria-expanded="false"
            aria-controls="notifDropdownMenu"
            title="Class notifications"
          >
            <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/>
              <path d="M13.73 21a2 2 0 0 1-3.46 0"/>
            </svg>
            <span class="notif-unread-badge" id="headerNotifBadge" hidden>0</span>
          </button>

          <div
            class="notif-dropdown-menu"
            id="notifDropdownMenu"
            role="menu"
            aria-label="Class notifications"
            hidden
          >
            <div class="notif-drop-header">
              <strong>Notifications</strong>
              <button type="button" class="notif-mark-all-btn" id="notifMarkAllReadBtn" hidden>Mark all read</button>
            </div>
            <div class="notif-drop-list" id="notifDropdownList">
              <p class="notif-drop-empty">You are all caught up — no notifications yet.</p>
            </div>
            <div class="notif-drop-footer">
              <a href="account.html?section=classes" class="notif-drop-footer-link">My Classes</a>
              <span class="notif-drop-footer-sep" aria-hidden="true">·</span>
              <a href="account.html?section=settings" class="notif-drop-footer-link">Email Settings</a>
            </div>
          </div>
        </div>

        <div class="account-menu-wrap" id="accountMenuWrap">
          <button
            type="button"
            class="account-header-btn"
            id="headerAccountBtn"
            aria-label="Sign in or register account"
            aria-haspopup="menu"
            aria-expanded="false"
            aria-controls="accountDropdownMenu"
            title="Account, Profile &amp; Membership"
          >
            <span class="account-avatar-badge account-avatar-guest" aria-hidden="true">👤</span>
            <span class="account-btn-label">Sign In</span>
          </button>

          <div
            class="account-dropdown-menu"
            id="accountDropdownMenu"
            role="menu"
            aria-label="Account menu"
            hidden
          >
            <div class="account-drop-header">
              <span class="account-avatar-badge account-drop-avatar" id="accountDropAvatar" aria-hidden="true">👤</span>
              <div class="account-drop-identity">
                <strong class="account-drop-name" id="accountDropName">Account</strong>
                <span class="account-drop-meta" id="accountDropMeta">Member</span>
              </div>
            </div>
            <div class="account-drop-divider" aria-hidden="true"></div>
            <div class="account-drop-items">
              <button type="button" class="account-drop-item" id="accountDropProfileBtn" role="menuitem" data-account-section="profile">
                <span class="account-drop-icon" aria-hidden="true">👤</span>
                <span class="account-drop-label">My Account</span>
              </button>
              <a href="teacher.html" class="account-drop-item" id="accountDropTeacherLink" role="menuitem" data-desktop-portal-only="true" hidden>
                <span class="account-drop-icon" aria-hidden="true">🎓</span>
                <span class="account-drop-label">Teacher Portal</span>
              </a>
              <a href="admin.html" class="account-drop-item" id="accountDropAdminLink" role="menuitem" data-desktop-portal-only="true" hidden>
                <span class="account-drop-icon" aria-hidden="true">⚙️</span>
                <span class="account-drop-label">Admin Portal</span>
              </a>
            </div>
            <div class="account-drop-divider" aria-hidden="true"></div>
            <div class="account-drop-theme-row">
              <div class="account-drop-theme-info">
                <span class="account-drop-icon" aria-hidden="true">🎨</span>
                <div class="account-drop-theme-copy">
                  <span class="account-drop-theme-title">Theme Mode</span>
                  <span class="account-drop-theme-status" id="accountDropThemeStatus">Light Mode</span>
                </div>
              </div>
              <button type="button" class="theme-toggle-btn account-drop-theme-btn" id="accountDropThemeBtn" role="switch" aria-checked="false" aria-label="Switch to dark mode" title="Switch to dark mode">
                <span class="theme-icon theme-icon-moon" aria-hidden="true">🌙</span>
                <span class="theme-icon theme-icon-sun" aria-hidden="true">☀️</span>
                <span class="sr-only">Switch to dark mode</span>
              </button>
            </div>
            <div class="account-drop-divider" aria-hidden="true"></div>
            <button type="button" class="account-drop-item account-drop-signout" id="accountDropSignOutBtn" role="menuitem">
              <span class="account-drop-icon" aria-hidden="true">↩</span>
              <span class="account-drop-label">Sign Out</span>
            </button>
          </div>
        </div>

        <button class="menu-toggle" id="menuToggle" type="button" aria-label="Toggle menu and settings" aria-expanded="false" title="Menu">
          <span class="menu-toggle-icon" aria-hidden="true">☰</span>
          <span class="menu-toggle-label">Menu</span>
        </button>
      </div>
    </div>

    <nav class="main-nav" id="mainNav" aria-label="Overflow menu and settings" aria-hidden="true">
      <div class="hide-menu-header">
        <div class="hide-menu-header-top">
          <span class="hide-menu-title">Menu</span>
          <button type="button" class="hide-menu-close-btn" id="hideMenuCloseBtn" aria-label="Close menu" title="Close menu">✕</button>
        </div>
        <span class="hide-menu-subtitle">Account, more pages &amp; display settings</span>
      </div>

      <button type="button" class="hide-menu-account-btn" id="mobileAccountBtn" aria-label="Sign in or register account" title="Account, Profile &amp; Membership">
        <span class="account-avatar-badge account-avatar-guest" id="mobileAccountAvatar" aria-hidden="true">👤</span>
        <span class="hide-menu-account-text">
          <strong class="hide-menu-account-name" id="mobileAccountName">Sign In</strong>
          <span class="hide-menu-account-sub" id="mobileAccountSubtext">Sign in, register &amp; manage membership</span>
        </span>
        <span class="hide-menu-account-chevron" aria-hidden="true">›</span>
      </button>

      <div class="hide-menu-nav-links" id="hideMenuNavLinks">
        <a href="index.html" class="hide-menu-link" data-nav-key="home" data-nav-priority="core">
          <span class="menu-link-icon" aria-hidden="true">🏠</span>
          <span class="hide-menu-link-text">Home</span>
        </a>
        <a href="story.html" class="hide-menu-link" data-nav-key="stories" data-nav-priority="secondary">
          <span class="menu-link-icon" aria-hidden="true">📖</span>
          <span class="hide-menu-link-text">Stories</span>
        </a>
        <a href="reels.html" class="hide-menu-link" data-nav-key="reels" data-nav-priority="secondary">
          <span class="menu-link-icon" aria-hidden="true">🎬</span>
          <span class="hide-menu-link-text">Reels</span>
        </a>
        <a href="games.html" class="hide-menu-link" data-nav-key="games" data-nav-priority="secondary">
          <span class="menu-link-icon" aria-hidden="true">🎮</span>
          <span class="hide-menu-link-text">Games</span>
        </a>
        <a href="subjects.html" class="hide-menu-link" data-nav-key="lessons" data-nav-priority="core">
          <span class="menu-link-icon" aria-hidden="true">📚</span>
          <span class="hide-menu-link-text">Lessons</span>
        </a>
        <a href="teacher.html" class="hide-menu-link hide-menu-teacher-link" id="mobileTeacherLink" data-desktop-portal-only="true" hidden>
          <span class="menu-link-icon" aria-hidden="true">🎓</span>
          <span class="hide-menu-link-text">Teacher Portal</span>
        </a>
        <a href="admin.html" class="hide-menu-link hide-menu-admin-link" id="mobileAdminLink" data-desktop-portal-only="true" hidden>
          <span class="menu-link-icon" aria-hidden="true">⚙️</span>
          <span class="hide-menu-link-text">Admin Portal</span>
        </a>
      </div>

      <div class="hide-menu-divider" id="hideMenuNavDivider" aria-hidden="true"></div>

      <div class="hide-menu-tools">
        <div class="hide-menu-section-label">Appearance</div>
        <div class="hide-menu-theme-row">
          <div class="hide-menu-theme-info">
            <span class="hide-menu-theme-icon" aria-hidden="true">🎨</span>
            <div class="hide-menu-theme-text">
              <strong class="hide-menu-theme-title">Theme Mode</strong>
              <span class="hide-menu-theme-status" id="mobileThemeStatusText">Light Mode (Active)</span>
            </div>
          </div>
          <button type="button" class="theme-toggle-btn mobile-theme-toggle-btn" id="mobileThemeToggleBtn" role="switch" aria-checked="false" aria-label="Switch to dark mode" title="Switch to dark mode (Press to toggle)">
            <span class="theme-icon theme-icon-moon" aria-hidden="true">🌙</span>
            <span class="theme-icon theme-icon-sun" aria-hidden="true">☀️</span>
            <span class="sr-only">Switch to dark mode</span>
          </button>
        </div>
      </div>

      <button type="button" class="hide-menu-signout-btn" id="mobileSignOutBtn" hidden>
        <span aria-hidden="true">↩</span>
        <span>Sign Out</span>
      </button>
    </nav>
    <div id="themeLiveRegion" class="sr-only" aria-live="polite"></div>
  </header>
  `;

  // --- Responsive Top Header Overflow Fit Detection ---
  // Tier 1 (data-nav-tier="full"): All 5 student links + Account fit cleanly -> hide Menu button completely.
  // Tier 2 (.is-compact-actions): Account moves into Menu; keep all 5 student links + Menu visible (drawer hides duplicate links).
  // Tier 3 (.is-compact-actions + .is-compact-links): Very narrow screens -> keep Home & Lessons + Menu; drawer shows Stories, Reels, Games.
  let responsiveHeaderRaf = 0;
  let headerResizeObserver = null;

  function measureOuterWidth(el) {
    if (!el) return 0;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || el.hidden) return 0;
    const rectW = el.getBoundingClientRect().width || 0;
    // Ignore absolutely-positioned dropdown children when measuring action buttons
    if (el.classList && el.classList.contains('nav-actions')) {
      return Math.ceil(rectW);
    }
    const scrollW = el.scrollWidth || 0;
    return Math.ceil(Math.max(rectW, scrollW));
  }

  function syncResponsiveHeaderLayout() {
    const header = document.querySelector('header.site-header');
    if (!header) return;
    const navContainer = header.querySelector('.nav-container');
    if (!navContainer) return;

    const containerWidth = navContainer.clientWidth;
    if (!containerWidth || containerWidth < 120) return;

    const logo = navContainer.querySelector('.logo');
    const desktopNav = navContainer.querySelector('.desktop-nav');
    const navActions = navContainer.querySelector('.nav-actions');
    if (!desktopNav || !navActions) return;

    // 1. Test Tier 1: All 5 student links + Account button fit with Menu button hidden
    header.classList.remove('is-compact-actions', 'is-compact-links');
    header.dataset.navTier = 'full';

    const cs1 = window.getComputedStyle(navContainer);
    const pad1 = (parseFloat(cs1.paddingLeft) || 0) + (parseFloat(cs1.paddingRight) || 0);
    const gap1 = parseFloat(cs1.columnGap || cs1.gap) || 16;
    const avail1 = containerWidth - pad1;

    const logoW1 = measureOuterWidth(logo);
    const navW1 = measureOuterWidth(desktopNav);
    const actionsW1 = measureOuterWidth(navActions);
    const needed1 = logoW1 + navW1 + actionsW1 + gap1 * 2 + 8;

    const dropdownOpen = isAccountMenuOpen() || isNotifMenuOpen();
    if (needed1 <= avail1 && (dropdownOpen || navContainer.scrollWidth <= containerWidth + 1)) {
      closeMobileMenu();
      return;
    }

    // 2. Test Tier 2: Move Account button into Menu; keep all 5 student links + Menu visible
    if (!isNotifMenuOpen()) {
      closeAccountMenu();
    }
    header.classList.add('is-compact-actions');
    header.dataset.navTier = 'compact-actions';

    const cs2 = window.getComputedStyle(navContainer);
    const pad2 = (parseFloat(cs2.paddingLeft) || 0) + (parseFloat(cs2.paddingRight) || 0);
    const gap2 = parseFloat(cs2.columnGap || cs2.gap) || 12;
    const avail2 = containerWidth - pad2;

    const logoW2 = measureOuterWidth(logo);
    const navW2 = measureOuterWidth(desktopNav);
    const actionsW2 = measureOuterWidth(navActions);
    const needed2 = logoW2 + navW2 + actionsW2 + gap2 * 2 + 6;

    if (needed2 <= avail2 && navContainer.scrollWidth <= containerWidth + 1) {
      return;
    }

    // 3. Tier 3: Very narrow screen -> keep Home & Lessons + Menu; move Stories, Reels, Games into Menu drawer
    header.classList.add('is-compact-links');
    header.dataset.navTier = 'compact-links';
  }

  function scheduleResponsiveHeaderSync() {
    if (responsiveHeaderRaf) {
      window.cancelAnimationFrame(responsiveHeaderRaf);
    }
    responsiveHeaderRaf = window.requestAnimationFrame(function () {
      responsiveHeaderRaf = 0;
      syncResponsiveHeaderLayout();
    });
  }

  function bindResponsiveHeaderObservers() {
    const header = document.querySelector('header.site-header');
    if (!header) return;
    const navContainer = header.querySelector('.nav-container');
    if (typeof ResizeObserver === 'function' && navContainer) {
      if (headerResizeObserver) {
        headerResizeObserver.disconnect();
      }
      headerResizeObserver = new ResizeObserver(function () {
        scheduleResponsiveHeaderSync();
      });
      headerResizeObserver.observe(navContainer);
    }
    const logoImg = header.querySelector('.site-brand-logo-img');
    if (logoImg && !logoImg.complete) {
      logoImg.addEventListener('load', scheduleResponsiveHeaderSync, { once: true });
      logoImg.addEventListener('error', scheduleResponsiveHeaderSync, { once: true });
    }
    syncResponsiveHeaderLayout();
    scheduleResponsiveHeaderSync();
  }

  window.syncLinguaResponsiveHeader = scheduleResponsiveHeaderSync;
  window.addEventListener('resize', scheduleResponsiveHeaderSync, { passive: true });
  window.addEventListener('orientationchange', scheduleResponsiveHeaderSync, { passive: true });
  if (document.fonts && document.fonts.ready && typeof document.fonts.ready.then === 'function') {
    document.fonts.ready.then(scheduleResponsiveHeaderSync).catch(function () {});
  }

  async function injectHeader() {
    const container = document.getElementById('sharedHeader');
    // Render immediate fallback if container is currently empty to avoid any delay
    if (container && (!container.innerHTML || !container.innerHTML.trim())) {
      container.innerHTML = FALLBACK_HEADER_HTML;
      highlightActiveNavLink();
      updateThemeButtonUI(document.documentElement.getAttribute('data-theme') || getStoredTheme());
      bindResponsiveHeaderObservers();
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

    // Bind responsive width measurement & apply initial tier
    bindResponsiveHeaderObservers();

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
      const defaultImg = logoLink.querySelector('img');
      if (defaultImg && !defaultImg.complete) {
        defaultImg.addEventListener('load', scheduleResponsiveHeaderSync, { once: true });
      }
      scheduleResponsiveHeaderSync();
      return;
    }
    const version = (cfg && (cfg.updatedAt || cfg.updated_at)) || '1';
    logoLink.classList.add('has-custom-logo');
    logoLink.innerHTML = '';
    const img = document.createElement('img');
    img.className = 'site-brand-logo-img';
    img.alt = 'JiedeEdu';
    img.decoding = 'async';
    img.addEventListener('load', scheduleResponsiveHeaderSync, { once: true });
    const onFinalError = function () {
      logoLink.classList.remove('has-custom-logo');
      logoLink.innerHTML = DEFAULT_HEADER_LOGO_HTML;
      scheduleResponsiveHeaderSync();
    };
    if (window.LinguaBackend && typeof window.LinguaBackend.attachMediaFallback === 'function') {
      window.LinguaBackend.attachMediaFallback(img, rawUrl, { version, onFinalError });
    } else {
      img.src = resolveLogoAssetUrl(rawUrl, version);
      img.onerror = onFinalError;
    }
    logoLink.appendChild(img);
    scheduleResponsiveHeaderSync();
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

    const isNativeApp = Boolean(
      (window.LinguaBackend && typeof window.LinguaBackend.isCapacitorNative === 'function' && window.LinguaBackend.isCapacitorNative()) ||
      window.__JIEDE_MOBILE_APP__ === true ||
      window.location.protocol === 'capacitor:' ||
      window.location.protocol === 'ionic:'
    );
    const isPortalRestricted = isNativeApp || (typeof window.innerWidth === 'number' && window.innerWidth <= 768);
    if (document.documentElement) {
      document.documentElement.classList.toggle('is-capacitor-app', isNativeApp);
      document.documentElement.classList.toggle('is-mobile-portal-restricted', isPortalRestricted);
    }

    const showTeacherPortal = isTeacher && !isPortalRestricted;
    const showAdminPortal = isAdmin && !isPortalRestricted;

    const accountDropTeacherLink = document.getElementById('accountDropTeacherLink');
    if (accountDropTeacherLink) {
      accountDropTeacherLink.hidden = !showTeacherPortal;
    }

    const mobileTeacherLink = document.getElementById('mobileTeacherLink');
    if (mobileTeacherLink) {
      mobileTeacherLink.hidden = !showTeacherPortal;
    }

    const accountDropAdminLink = document.getElementById('accountDropAdminLink');
    if (accountDropAdminLink) {
      accountDropAdminLink.hidden = !showAdminPortal;
    }

    const mobileAdminLink = document.getElementById('mobileAdminLink');
    if (mobileAdminLink) {
      mobileAdminLink.hidden = !showAdminPortal;
    }

    const mobileSignOutBtn = document.getElementById('mobileSignOutBtn');
    if (mobileSignOutBtn) {
      mobileSignOutBtn.hidden = !isSignedIn;
    }

    const navDivider = document.getElementById('hideMenuNavDivider');
    if (navDivider) {
      const headerEl = document.querySelector('header.site-header');
      const isCompactActionsOnly = Boolean(
        headerEl && headerEl.classList.contains('is-compact-actions') && !headerEl.classList.contains('is-compact-links')
      );
      const hasPortalInDrawer = showTeacherPortal || showAdminPortal;
      navDivider.hidden = isCompactActionsOnly && !hasPortalInDrawer;
    }

    if (!isSignedIn) {
      closeAccountMenu();
    }

    scheduleResponsiveHeaderSync();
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
        s3.src = resolveHeaderAppUrl('auth-ui.js?v=excel136');
        s3.defer = true;
        document.body.appendChild(s3);
      }
    };
    const loadFastAuth = () => {
      if (!window.__linguaFastAuthInstalled && !document.querySelector('script[src*="fast-auth.js"]')) {
        const s2 = document.createElement('script');
        s2.src = resolveHeaderAppUrl('fast-auth.js?v=excel67');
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
      s1.src = resolveHeaderAppUrl('vendor/firebase-app.js?v=excel136');
      s1.defer = true;
      s1.onload = loadFastAuth;
      document.body.appendChild(s1);
    } else {
      loadFastAuth();
    }
  }

  function rewriteStandalonePortalLinks() {
    const target = String(window.__JIEDE_APP_TARGET__ || '').trim().toLowerCase();
    if (target !== 'teacher' && target !== 'admin') return;
    const isExternal = Boolean(
      window.LinguaBackend &&
        typeof window.LinguaBackend.isStandaloneExternalPortal === 'function' &&
        window.LinguaBackend.isStandaloneExternalPortal()
    );
    if (!isExternal) return;

    const base = 'https://jiede-edu.com';
    const map = {
      'index.html': base + '/',
      'story.html': base + '/story',
      'reels.html': base + '/reels',
      'games.html': base + '/games',
      'subjects.html': base + '/subjects',
      'lessons.html': base + '/lessons',
      'mock-exam.html': base + '/mock-exam',
      'account.html': base + '/account.html',
      'teacher.html': base + '/teacher',
      'admin.html': base + '/admin'
    };

    document.querySelectorAll('a[href]').forEach(link => {
      const rawHref = String(link.getAttribute('href') || '').trim();
      const lower = rawHref.toLowerCase();
      if (Object.prototype.hasOwnProperty.call(map, lower)) {
        if ((target === 'teacher' && lower === 'teacher.html') || (target === 'admin' && lower === 'admin.html')) {
          link.setAttribute('href', 'index.html');
        } else {
          link.setAttribute('href', map[lower]);
        }
      }
    });
  }

  // Active navigation link highlighter with bold colored text & dot indicator support
  function highlightActiveNavLink() {
    try {
      rewriteStandalonePortalLinks();
      const appTarget = String(window.__JIEDE_APP_TARGET__ || '').trim().toLowerCase();
      const pathname = window.location.pathname || '';
      const segments = pathname.split('/').filter(Boolean);
      let currentFile = (segments.pop() || 'index.html').toLowerCase().split('?')[0].split('#')[0];

      if (!currentFile || currentFile === '' || currentFile === 'index') {
        currentFile = 'index.html';
      }
      if (appTarget === 'teacher' && currentFile === 'index.html') {
        currentFile = 'teacher.html';
      } else if (appTarget === 'admin' && currentFile === 'index.html') {
        currentFile = 'admin.html';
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
        // Lessons & Subjects matching (covers subjects.html, lessons.html, lessons-adult.html, lessons-kids.html)
        else if (
          (currentFile.startsWith('lesson') || currentFile.startsWith('subject')) &&
          (linkFile.startsWith('lesson') || linkFile.startsWith('subject'))
        ) {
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
        // Teacher Portal matching (covers /teacher and teacher.html)
        else if (currentFile.startsWith('teacher') && linkFile.startsWith('teacher')) {
          isMatch = true;
        }
        // Admin Portal matching (covers /admin and admin.html)
        else if (currentFile.startsWith('admin') && linkFile.startsWith('admin')) {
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

  // Live Online / Offline Connectivity Banner & Web Service Worker Registration
  function initMobileConnectivityAndSw() {
    const isNativeApp = Boolean(
      (window.LinguaBackend && typeof window.LinguaBackend.isCapacitorNative === 'function' && window.LinguaBackend.isCapacitorNative()) ||
      window.__JIEDE_MOBILE_APP__ === true ||
      window.location.protocol === 'capacitor:' ||
      window.location.protocol === 'ionic:'
    );

    if (
      !isNativeApp &&
      typeof navigator !== 'undefined' &&
      'serviceWorker' in navigator &&
      (window.location.protocol === 'https:' || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')
    ) {
      window.addEventListener('load', function () {
        navigator.serviceWorker.register('sw.js').catch(function () {});
      });
    }

    if (document.getElementById('lpNetworkBanner')) return;
    const banner = document.createElement('div');
    banner.id = 'lpNetworkBanner';
    banner.className = 'lp-network-banner';
    banner.setAttribute('role', 'status');
    banner.setAttribute('aria-live', 'polite');

    const textEl = document.createElement('span');
    textEl.className = 'lp-network-banner-text';
    banner.appendChild(textEl);

    const actionEl = document.createElement('a');
    actionEl.className = 'lp-network-banner-action';
    actionEl.href = 'offline.html';
    actionEl.textContent = 'Offline Help';
    banner.appendChild(actionEl);

    document.body.appendChild(banner);

    let hideTimer = null;
    function showOffline() {
      if (hideTimer) {
        clearTimeout(hideTimer);
        hideTimer = null;
      }
      textEl.textContent = 'No internet connection. Some content may not load.';
      actionEl.style.display = 'inline-flex';
      banner.classList.remove('is-online');
      banner.classList.add('is-offline', 'is-visible');
    }

    function showBackOnline() {
      if (hideTimer) clearTimeout(hideTimer);
      textEl.textContent = 'Back online.';
      actionEl.style.display = 'none';
      banner.classList.remove('is-offline');
      banner.classList.add('is-online', 'is-visible');
      hideTimer = setTimeout(function () {
        banner.classList.remove('is-visible');
      }, 2600);
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      showOffline();
    }

    window.addEventListener('offline', showOffline);
    window.addEventListener('online', showBackOnline);
    window.addEventListener('resize', function () {
      syncMemberMenuVisibility();
    }, { passive: true });
  }

  window.addEventListener('scroll', handleHeaderScroll, { passive: true });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      highlightActiveNavLink();
      injectHeader();
      initMobileConnectivityAndSw();
    });
  } else {
    highlightActiveNavLink();
    injectHeader();
    initMobileConnectivityAndSw();
  }
})();
