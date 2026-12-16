/**
 * =========================================================
 * JIEDEEDU - STANDALONE SELF-HEALING WELCOME EMAIL & GMAIL HELPER
 * Ensures Admin Portal (including custom domain www.jiede-edu.com)
 * always has working Gmail OAuth (jiedeedu@gmail.com) and Welcome Email
 * controls even if vendor/firebase-app.js is cached or Cloudflare Worker
 * routes are not yet deployed.
 * =========================================================
 */
(function (global) {
  'use strict';

  var GMAIL_SENDER_EMAIL = 'jiedeedu@gmail.com';
  var GMAIL_OAUTH_SCOPES = [
    'https://www.googleapis.com/auth/gmail.send',
    'https://www.googleapis.com/auth/userinfo.email'
  ];
  var FALLBACK_CONFIG_STORAGE_KEY = 'jiede_welcome_email_config_fallback_v1';
  var FALLBACK_QUEUE_STORAGE_KEY = 'jiede_welcome_email_queue_fallback_v1';
  var SCRIPT_SRC =
    typeof document !== 'undefined' && document.currentScript && document.currentScript.src
      ? String(document.currentScript.src)
      : '';

  // Strictly in-memory token/secret state (never written to localStorage/sessionStorage)
  var memAccessToken = null;
  var memConnectedEmail = '';
  var memConnectedAt = 0;
  var memFallbackRelaySecret = '';
  var memFallbackEmailjsPrivateKey = '';
  var memFallbackBrevoApiKey = '';

  var helperDiagnostics = {
    helperSource: 'initializing',
    backendMode: 'checking',
    lastSyncTarget: '',
    lastSyncWarning: '',
    lastError: '',
    lastCheckedAt: 0,
    firebaseConfigLoaded: false,
    oAuthClientIdPresent: false,
    authDomain: ''
  };

  var nativeRefs = {
    captured: false,
    getGmailSenderStatus: null,
    connectGmailSender: null,
    disconnectGmailSender: null,
    fetchWelcomeEmailState: null,
    saveWelcomeEmailConfig: null,
    sendWelcomeEmailViaGmail: null,
    dismissWelcomeEmailQueueItems: null
  };

  var firebaseConfigPromise = null;
  var firebaseAuthSdkPromise = null;
  var gisScriptPromise = null;

  function resolveAppUrl(relPath) {
    var clean = String(relPath || '').replace(/^\/+/, '');
    if (SCRIPT_SRC) {
      try {
        return new URL(clean, SCRIPT_SRC).href;
      } catch (_) {}
    }
    return '/' + clean;
  }

  function getDefaultEmailTemplates() {
    return {
      welcome: {
        templateId: 'welcome',
        name: 'Welcome Email',
        eventKey: 'welcome',
        isBuiltIn: true,
        enabled: true,
        autoSend: true,
        emailjsTemplateIdOverride: '',
        senderName: 'JiedeEdu',
        subject: 'Welcome to JiedeEdu, {{name}}!',
        bodyText: [
          'Hello {{name}},',
          '',
          'Welcome to JiedeEdu! Your {{role}} account ({{email}}) is now ready.',
          '',
          'Sign in anytime to start your Mandarin lessons, interactive stories, short reels, and practice games.',
          '',
          'Warm regards,',
          'JiedeEdu Team'
        ].join('\n'),
        ctaLabel: 'Open JiedeEdu',
        ctaUrl: 'https://www.jiede-edu.com',
        updatedAt: ''
      },
      email_verification: {
        templateId: 'email_verification',
        name: 'Email Verification',
        eventKey: 'email_verification',
        isBuiltIn: true,
        enabled: true,
        autoSend: true,
        emailjsTemplateIdOverride: '',
        senderName: 'JiedeEdu',
        subject: 'Verify your JiedeEdu email address',
        bodyText: [
          'Hello {{name}},',
          '',
          'Please confirm your email address ({{email}}) for your JiedeEdu account using the verification code below:',
          '',
          'Verification Code: {{verificationCode}}',
          '',
          'This code expires in 15 minutes. If you did not request this verification, you can safely ignore this email.',
          '',
          'Warm regards,',
          'JiedeEdu Team'
        ].join('\n'),
        ctaLabel: 'Open JiedeEdu',
        ctaUrl: 'https://www.jiede-edu.com',
        updatedAt: ''
      },
      membership_request: {
        templateId: 'membership_request',
        name: 'Membership Subscription Request',
        eventKey: 'membership_request',
        isBuiltIn: true,
        enabled: true,
        autoSend: true,
        emailjsTemplateIdOverride: '',
        senderName: 'JiedeEdu',
        subject: 'Membership request received — {{planTitle}}',
        bodyText: [
          'Hello {{name}},',
          '',
          'Thank you for submitting your membership subscription request ({{requestId}}) on JiedeEdu.',
          '',
          'Plan: {{planTitle}}',
          'Amount: {{amountLabel}}',
          '',
          'Our team is reviewing your payment confirmation and will activate your access shortly.',
          '',
          'Warm regards,',
          'JiedeEdu Team'
        ].join('\n'),
        ctaLabel: 'Check Request Status',
        ctaUrl: 'https://www.jiede-edu.com',
        updatedAt: ''
      },
      membership_approved: {
        templateId: 'membership_approved',
        name: 'Membership Subscription Successful',
        eventKey: 'membership_approved',
        isBuiltIn: true,
        enabled: true,
        autoSend: true,
        emailjsTemplateIdOverride: '',
        senderName: 'JiedeEdu',
        subject: 'Your JiedeEdu membership is now active — {{planTitle}}',
        bodyText: [
          'Hello {{name}},',
          '',
          'Great news! Your membership subscription for {{planTitle}} has been approved and is now active.',
          '',
          'Validity / Expiry: {{expiryDate}}',
          '',
          'Sign in anytime to enjoy your unlocked Mandarin lessons, audio stories, and practice exercises.',
          '',
          'Warm regards,',
          'JiedeEdu Team'
        ].join('\n'),
        ctaLabel: 'Start Learning',
        ctaUrl: 'https://www.jiede-edu.com',
        updatedAt: ''
      }
    };
  }

  function getDefaultConfig() {
    var templates = getDefaultEmailTemplates();
    var w = templates.welcome;
    return {
      enabled: true,
      deliveryMode: 'apps_script',
      autoSendOnRegister: true,
      appsScriptUrl: '',
      hasAppsScriptSecret: false,
      relayConfigured: false,
      envRelayConfigured: false,
      emailjsServiceId: '',
      emailjsTemplateId: '',
      emailjsPublicKey: '',
      hasEmailjsPrivateKey: false,
      emailjsConfigured: false,
      envEmailjsConfigured: false,
      brevoSenderEmail: GMAIL_SENDER_EMAIL,
      hasBrevoApiKey: false,
      brevoConfigured: false,
      envBrevoConfigured: false,
      senderEmail: GMAIL_SENDER_EMAIL,
      senderName: w.senderName,
      subject: w.subject,
      bodyText: w.bodyText,
      ctaLabel: w.ctaLabel,
      ctaUrl: w.ctaUrl,
      templates: templates
    };
  }

  function stripHeaderControls(val, maxLen) {
    return String(val || '')
      .replace(/[\r\n\0]+/g, ' ')
      .trim()
      .slice(0, maxLen || 200);
  }

  function normalizeDeliveryMode(rawMode) {
    var m = String(rawMode || '').trim().toLowerCase();
    if (m === 'gmail_oauth') return 'gmail_oauth';
    if (m === 'emailjs') return 'emailjs';
    if (m === 'brevo') return 'brevo';
    return 'apps_script';
  }

  function sanitizeOptionalEmail(rawEmail, fallback) {
    var clean = stripHeaderControls(rawEmail || '', 160).toLowerCase();
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) return clean;
    return fallback || GMAIL_SENDER_EMAIL;
  }

  function sanitizeHttpUrl(rawUrl, fallback) {
    var raw = String(rawUrl || '').trim().slice(0, 300);
    if (!raw) return fallback || 'https://www.jiede-edu.com';
    try {
      var parsed = new URL(raw);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.toString();
      }
    } catch (_) {}
    return fallback || 'https://www.jiede-edu.com';
  }

  function sanitizeAppsScriptUrl(rawUrl, strict) {
    var raw = String(rawUrl || '').trim().slice(0, 500);
    if (!raw || /^\(configured via/i.test(raw)) return '';
    try {
      var parsed = new URL(raw);
      var hostOk = parsed.protocol === 'https:' && parsed.hostname.toLowerCase() === 'script.google.com';
      var pathOk = /^\/macros\/(?:u\/\d+\/)?s\/[A-Za-z0-9_-]+\/exec$/i.test(parsed.pathname);
      if (hostOk && pathOk) {
        return 'https://script.google.com' + parsed.pathname;
      }
    } catch (_) {}
    if (strict) {
      throw new Error('Apps Script Web App URL must start with https://script.google.com/macros/s/... and end with /exec.');
    }
    return '';
  }

  function sanitizeTemplateId(rawId) {
    return String(rawId || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 64);
  }

  function sanitizeSingleEmailTemplate(rawTpl, fallbackTpl) {
    var builtInDefaults = getDefaultEmailTemplates();
    var src = rawTpl && typeof rawTpl === 'object' ? rawTpl : {};
    var fb = fallbackTpl && typeof fallbackTpl === 'object' ? fallbackTpl : builtInDefaults.welcome;
    var tplId = sanitizeTemplateId(src.templateId || fb.templateId || '') || 'custom_template';
    var isBuiltIn = Boolean(builtInDefaults[tplId]);
    var defaultEventKey = isBuiltIn ? tplId : 'custom';
    var rawEventKey = sanitizeTemplateId(src.eventKey || fb.eventKey || defaultEventKey) || defaultEventKey;
    var eventKey = isBuiltIn ? tplId : rawEventKey;
    var name = stripHeaderControls(src.name !== undefined ? src.name : fb.name || tplId, 80) || fb.name || tplId;
    var enabled = typeof src.enabled === 'boolean' ? src.enabled : typeof fb.enabled === 'boolean' ? fb.enabled : true;
    var autoSend = typeof src.autoSend === 'boolean' ? src.autoSend : typeof fb.autoSend === 'boolean' ? fb.autoSend : isBuiltIn;
    var emailjsTemplateIdOverride = stripHeaderControls(
      src.emailjsTemplateIdOverride !== undefined ? src.emailjsTemplateIdOverride : fb.emailjsTemplateIdOverride || '',
      120
    );
    var senderName =
      stripHeaderControls(src.senderName !== undefined ? src.senderName : fb.senderName || 'JiedeEdu', 80) || 'JiedeEdu';
    var subject =
      stripHeaderControls(src.subject !== undefined ? src.subject : fb.subject || 'Message from JiedeEdu', 180) ||
      fb.subject ||
      'Message from JiedeEdu';
    var bodyRaw = String(src.bodyText !== undefined ? src.bodyText : fb.bodyText !== undefined ? fb.bodyText : '')
      .trim()
      .slice(0, 4000);
    var bodyText = bodyRaw || fb.bodyText || 'Hello {{name}},';
    var ctaLabel = stripHeaderControls(src.ctaLabel !== undefined ? src.ctaLabel : fb.ctaLabel !== undefined ? fb.ctaLabel : '', 60);
    var ctaUrl = sanitizeHttpUrl(src.ctaUrl !== undefined ? src.ctaUrl : fb.ctaUrl || 'https://www.jiede-edu.com', 'https://www.jiede-edu.com');
    return {
      templateId: tplId,
      name: name,
      eventKey: eventKey,
      isBuiltIn: isBuiltIn,
      enabled: enabled,
      autoSend: autoSend,
      emailjsTemplateIdOverride: emailjsTemplateIdOverride,
      senderName: senderName,
      subject: subject,
      bodyText: bodyText,
      ctaLabel: ctaLabel,
      ctaUrl: ctaUrl,
      updatedAt: String(src.updatedAt || fb.updatedAt || '').trim().slice(0, 40)
    };
  }

  function sanitizeEmailTemplatesMap(rawTemplates, legacyWelcomeFallback) {
    var builtInDefaults = getDefaultEmailTemplates();
    var inMap = rawTemplates && typeof rawTemplates === 'object' && !Array.isArray(rawTemplates) ? rawTemplates : {};
    var out = {};
    var builtKeys = Object.keys(builtInDefaults);
    for (var i = 0; i < builtKeys.length; i++) {
      var key = builtKeys[i];
      var defTpl = builtInDefaults[key];
      var fallbackItem = key === 'welcome' && legacyWelcomeFallback ? sanitizeSingleEmailTemplate(legacyWelcomeFallback, defTpl) : defTpl;
      out[key] = inMap[key]
        ? sanitizeSingleEmailTemplate(Object.assign({}, inMap[key], { templateId: key, isBuiltIn: true, eventKey: key }), fallbackItem)
        : fallbackItem;
    }
    var customCount = 0;
    var allKeys = Object.keys(inMap);
    for (var j = 0; j < allKeys.length; j++) {
      if (customCount >= 26) break;
      var rawKey = allKeys[j];
      var cid = sanitizeTemplateId(rawKey || (inMap[rawKey] && inMap[rawKey].templateId));
      if (!cid || builtInDefaults[cid]) continue;
      var rawCustom = inMap[rawKey];
      if (!rawCustom || typeof rawCustom !== 'object') continue;
      out[cid] = sanitizeSingleEmailTemplate(
        Object.assign({}, rawCustom, { templateId: cid, isBuiltIn: false, eventKey: rawCustom.eventKey || 'custom' }),
        {
          templateId: cid,
          name: rawCustom.name || 'Custom Template',
          eventKey: 'custom',
          isBuiltIn: false,
          enabled: true,
          autoSend: false,
          emailjsTemplateIdOverride: '',
          senderName: 'JiedeEdu',
          subject: 'Update from JiedeEdu, {{name}}',
          bodyText: 'Hello {{name}},\n\n',
          ctaLabel: 'Open JiedeEdu',
          ctaUrl: 'https://www.jiede-edu.com',
          updatedAt: ''
        }
      );
      customCount += 1;
    }
    return out;
  }

  function sanitizeConfig(raw) {
    var defaults = getDefaultConfig();
    var src = raw && typeof raw === 'object' ? raw : {};
    var bodyRaw = String(src.bodyText !== undefined ? src.bodyText : defaults.bodyText)
      .trim()
      .slice(0, 4000);
    var deliveryMode = normalizeDeliveryMode(src.deliveryMode || defaults.deliveryMode);
    var cleanUrl =
      String(src.appsScriptUrl || '').indexOf('Configured via') !== -1
        ? String(src.appsScriptUrl)
        : sanitizeAppsScriptUrl(src.appsScriptUrl || '', false);
    var hasSecret = Boolean(src.hasAppsScriptSecret || memFallbackRelaySecret);

    var ejService = stripHeaderControls(src.emailjsServiceId || '', 120);
    var ejTemplate = stripHeaderControls(src.emailjsTemplateId || '', 120);
    var ejPublic = stripHeaderControls(src.emailjsPublicKey || '', 160);
    var hasEjPrivate = Boolean(src.hasEmailjsPrivateKey || memFallbackEmailjsPrivateKey);
    var ejConfigured = Boolean(src.emailjsConfigured || (ejService && ejTemplate && ejPublic));

    var brSender = sanitizeOptionalEmail(src.brevoSenderEmail || GMAIL_SENDER_EMAIL, GMAIL_SENDER_EMAIL);
    var hasBrKey = Boolean(src.hasBrevoApiKey || memFallbackBrevoApiKey);
    var brConfigured = Boolean(src.brevoConfigured || (hasBrKey && brSender));

    var legacyWelcome = {
      templateId: 'welcome',
      name: 'Welcome Email',
      eventKey: 'welcome',
      isBuiltIn: true,
      enabled: typeof src.enabled === 'boolean' ? src.enabled : defaults.enabled,
      autoSend: typeof src.autoSendOnRegister === 'boolean' ? src.autoSendOnRegister : defaults.autoSendOnRegister,
      senderName: stripHeaderControls(src.senderName || defaults.senderName, 80) || defaults.senderName,
      subject: stripHeaderControls(src.subject || defaults.subject, 180) || defaults.subject,
      bodyText: bodyRaw || defaults.bodyText,
      ctaLabel: stripHeaderControls(src.ctaLabel !== undefined ? src.ctaLabel : defaults.ctaLabel, 60),
      ctaUrl: sanitizeHttpUrl(src.ctaUrl || defaults.ctaUrl, defaults.ctaUrl)
    };
    var templates = sanitizeEmailTemplatesMap(src.templates, legacyWelcome);
    // Keep templates.welcome aligned if top-level legacy fields were edited directly without templates.welcome
    if (src.templates && src.templates.welcome) {
      // templates.welcome takes precedence when explicitly supplied inside templates map
      templates.welcome = sanitizeSingleEmailTemplate(src.templates.welcome, templates.welcome);
    }
    var welcomeTpl = templates.welcome || legacyWelcome;

    return {
      enabled: welcomeTpl.enabled,
      deliveryMode: deliveryMode,
      autoSendOnRegister: welcomeTpl.autoSend,
      appsScriptUrl: cleanUrl,
      hasAppsScriptSecret: hasSecret,
      relayConfigured: Boolean(src.relayConfigured || (cleanUrl && hasSecret)),
      envRelayConfigured: Boolean(src.envRelayConfigured),
      emailjsServiceId: ejService,
      emailjsTemplateId: ejTemplate,
      emailjsPublicKey: ejPublic,
      hasEmailjsPrivateKey: hasEjPrivate,
      emailjsConfigured: ejConfigured,
      envEmailjsConfigured: Boolean(src.envEmailjsConfigured),
      brevoSenderEmail: brSender,
      hasBrevoApiKey: hasBrKey,
      brevoConfigured: brConfigured,
      envBrevoConfigured: Boolean(src.envBrevoConfigured),
      senderEmail: GMAIL_SENDER_EMAIL,
      senderName: welcomeTpl.senderName,
      subject: welcomeTpl.subject,
      bodyText: welcomeTpl.bodyText,
      ctaLabel: welcomeTpl.ctaLabel,
      ctaUrl: welcomeTpl.ctaUrl,
      templates: templates
    };
  }

  function resolveTemplateFromConfig(cfgInput, templateId) {
    var cfg = sanitizeConfig(cfgInput);
    var tid = sanitizeTemplateId(templateId || 'welcome') || 'welcome';
    return (cfg.templates && cfg.templates[tid]) || (cfg.templates && cfg.templates.welcome) || getDefaultEmailTemplates().welcome;
  }

  function generateRelaySecret() {
    var chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
    var out = 'jd_';
    if (global.crypto && typeof global.crypto.getRandomValues === 'function') {
      var arr = new Uint8Array(28);
      global.crypto.getRandomValues(arr);
      for (var i = 0; i < arr.length; i++) {
        out += chars[arr[i] % chars.length];
      }
      return out;
    }
    for (var j = 0; j < 28; j++) {
      out += chars[Math.floor(Math.random() * chars.length)];
    }
    return out;
  }

  function buildAppsScriptSnippet(secret) {
    var safeSecret = stripHeaderControls(secret || '<PASTE_SHARED_SECRET>', 180).replace(/['\\]/g, '');
    return [
      "const RELAY_SECRET = '" + safeSecret + "';",
      '',
      'function doPost(e) {',
      '  try {',
      "    var payload = JSON.parse((e && e.postData && e.postData.contents) || '{}');",
      '    if (!RELAY_SECRET || payload.secret !== RELAY_SECRET) {',
      "      return jsonOut({ ok: false, error: 'Invalid relay secret.' });",
      '    }',
      "    var to = String(payload.to || '').trim();",
      "    var subject = String(payload.subject || 'Welcome to JiedeEdu').trim();",
      "    var text = String(payload.text || '');",
      "    var html = String(payload.html || '');",
      "    var senderName = String(payload.senderName || 'JiedeEdu').trim();",
      "    if (!to || to.indexOf('@') === -1) {",
      "      return jsonOut({ ok: false, error: 'Invalid recipient email.' });",
      '    }',
      '    GmailApp.sendEmail(to, subject, text, {',
      '      name: senderName,',
      '      htmlBody: html || undefined,',
      "      replyTo: 'jiedeedu@gmail.com'",
      '    });',
      "    return jsonOut({ ok: true, id: 'gas_' + new Date().getTime() });",
      '  } catch (err) {',
      "    return jsonOut({ ok: false, error: String(err && err.message ? err.message : err) });",
      '  }',
      '}',
      '',
      'function jsonOut(obj) {',
      '  return ContentService',
      '    .createTextOutput(JSON.stringify(obj))',
      '    .setMimeType(ContentService.MimeType.JSON);',
      '}'
    ].join('\n');
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function isAdminAuthorized() {
    var api = global.LinguaAuth;
    if (!api || typeof api.getState !== 'function') return false;
    var st = api.getState();
    return Boolean(st && st.user && st.isAdmin);
  }

  function clearMemoryToken() {
    memAccessToken = null;
    memConnectedEmail = '';
    memConnectedAt = 0;
    memFallbackRelaySecret = '';
    memFallbackEmailjsPrivateKey = '';
    memFallbackBrevoApiKey = '';
    helperDiagnostics.lastSyncTarget = '';
    helperDiagnostics.lastSyncWarning = '';
  }

  function readLocalJson(key, fallbackVal) {
    try {
      if (!global.localStorage) return fallbackVal;
      var raw = global.localStorage.getItem(key);
      if (!raw) return fallbackVal;
      return JSON.parse(raw);
    } catch (_) {
      return fallbackVal;
    }
  }

  function writeLocalJson(key, val) {
    try {
      if (global.localStorage) {
        global.localStorage.setItem(key, JSON.stringify(val));
      }
    } catch (_) {}
  }

  async function loadFirebaseConfig() {
    if (firebaseConfigPromise) return firebaseConfigPromise;
    firebaseConfigPromise = (async function () {
      var res = await fetch(resolveAppUrl('firebase-applet-config.json?t=' + Date.now()), {
        cache: 'no-store'
      });
      if (!res.ok) {
        throw new Error('Could not load firebase-applet-config.json (HTTP ' + res.status + ').');
      }
      var cfg = await res.json();
      helperDiagnostics.firebaseConfigLoaded = Boolean(cfg && cfg.apiKey && cfg.authDomain);
      helperDiagnostics.oAuthClientIdPresent = Boolean(cfg && cfg.oAuthClientId);
      helperDiagnostics.authDomain = String((cfg && cfg.authDomain) || '');
      return cfg;
    })().catch(function (err) {
      firebaseConfigPromise = null;
      throw err;
    });
    return firebaseConfigPromise;
  }

  async function loadFirebaseAuthEsm() {
    if (firebaseAuthSdkPromise) return firebaseAuthSdkPromise;
    firebaseAuthSdkPromise = (async function () {
      var appMod = await import('https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js');
      var authMod = await import('https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js');
      return { appMod: appMod, authMod: authMod };
    })().catch(function (err) {
      firebaseAuthSdkPromise = null;
      throw err;
    });
    return firebaseAuthSdkPromise;
  }

  function loadGoogleGsiScript() {
    if (global.google && global.google.accounts && global.google.accounts.oauth2) {
      return Promise.resolve(global.google);
    }
    if (gisScriptPromise) return gisScriptPromise;
    gisScriptPromise = new Promise(function (resolve, reject) {
      if (typeof document === 'undefined') {
        reject(new Error('Browser document unavailable for Google Sign-In.'));
        return;
      }
      var s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.async = true;
      s.defer = true;
      s.onload = function () {
        if (global.google && global.google.accounts && global.google.accounts.oauth2) {
          resolve(global.google);
        } else {
          reject(new Error('Google Identity Services loaded without oauth2 client.'));
        }
      };
      s.onerror = function () {
        gisScriptPromise = null;
        reject(new Error('Could not load Google Sign-In script (accounts.google.com).'));
      };
      document.head.appendChild(s);
    });
    return gisScriptPromise;
  }

  async function fetchVerifiedGoogleEmail(accessToken) {
    var infoRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: 'Bearer ' + accessToken }
    });
    if (!infoRes.ok) return '';
    var info = await infoRes.json().catch(function () {
      return {};
    });
    return String((info && info.email) || '').trim().toLowerCase();
  }

  async function connectViaFirebaseEsmPopup(cfg) {
    var sdk = await loadFirebaseAuthEsm();
    var apps = sdk.appMod.getApps();
    var existing = null;
    for (var i = 0; i < apps.length; i++) {
      if (apps[i] && apps[i].name === 'jiede-gmail-sender') {
        existing = apps[i];
        break;
      }
    }
    var appInstance = existing || sdk.appMod.initializeApp(cfg, 'jiede-gmail-sender');
    var gmailAuth = sdk.authMod.getAuth(appInstance);
    await sdk.authMod.setPersistence(gmailAuth, sdk.authMod.inMemoryPersistence).catch(function () {});

    var provider = new sdk.authMod.GoogleAuthProvider();
    for (var s = 0; s < GMAIL_OAUTH_SCOPES.length; s++) {
      provider.addScope(GMAIL_OAUTH_SCOPES[s]);
    }
    provider.setCustomParameters({
      prompt: 'select_account',
      login_hint: GMAIL_SENDER_EMAIL
    });

    var result = await sdk.authMod.signInWithPopup(gmailAuth, provider);
    var cred = sdk.authMod.GoogleAuthProvider.credentialFromResult(result);
    var accessToken = String((cred && cred.accessToken) || '').trim();
    var signedEmail = String((result && result.user && result.user.email) || '').trim().toLowerCase();

    if (!accessToken) {
      await sdk.authMod.signOut(gmailAuth).catch(function () {});
      throw new Error('Google Sign-In did not return a Gmail permission token. Please try again.');
    }

    var verifiedEmail = signedEmail || (await fetchVerifiedGoogleEmail(accessToken));
    if (verifiedEmail !== GMAIL_SENDER_EMAIL) {
      await sdk.authMod.signOut(gmailAuth).catch(function () {});
      throw new Error(
        'Signed in as ' + (verifiedEmail || 'a different account') + '. Please choose ' + GMAIL_SENDER_EMAIL + ' to send welcome emails.'
      );
    }

    memAccessToken = accessToken;
    memConnectedEmail = GMAIL_SENDER_EMAIL;
    memConnectedAt = Date.now();
    return getCombinedGmailSenderStatus();
  }

  async function connectViaGoogleGsiTokenClient(cfg) {
    var clientId = String((cfg && cfg.oAuthClientId) || '').trim();
    if (!clientId) {
      throw new Error('Google OAuth Client ID is not configured in firebase-applet-config.json.');
    }
    var googleObj = await loadGoogleGsiScript();
    var tokenResp = await new Promise(function (resolve, reject) {
      var settled = false;
      var client = googleObj.accounts.oauth2.initTokenClient({
        client_id: clientId,
        scope: GMAIL_OAUTH_SCOPES.join(' '),
        hint: GMAIL_SENDER_EMAIL,
        prompt: 'select_account',
        callback: function (resp) {
          if (settled) return;
          settled = true;
          if (!resp || resp.error || !resp.access_token) {
            reject(new Error((resp && (resp.error_description || resp.error)) || 'Google authorization was cancelled.'));
            return;
          }
          resolve(resp);
        },
        error_callback: function (err) {
          if (settled) return;
          settled = true;
          reject(new Error((err && (err.message || err.type)) || 'Google authorization popup failed or was blocked.'));
        }
      });
      client.requestAccessToken({ prompt: 'select_account', login_hint: GMAIL_SENDER_EMAIL });
    });

    var accessToken = String((tokenResp && tokenResp.access_token) || '').trim();
    var verifiedEmail = await fetchVerifiedGoogleEmail(accessToken);
    if (verifiedEmail !== GMAIL_SENDER_EMAIL) {
      throw new Error(
        'Signed in as ' + (verifiedEmail || 'a different account') + '. Please choose ' + GMAIL_SENDER_EMAIL + ' to send welcome emails.'
      );
    }

    memAccessToken = accessToken;
    memConnectedEmail = GMAIL_SENDER_EMAIL;
    memConnectedAt = Date.now();
    return getCombinedGmailSenderStatus();
  }

  function getCombinedGmailSenderStatus() {
    if (memAccessToken && memConnectedEmail === GMAIL_SENDER_EMAIL) {
      return {
        connected: true,
        email: GMAIL_SENDER_EMAIL,
        expectedEmail: GMAIL_SENDER_EMAIL,
        connectedAt: memConnectedAt || Date.now()
      };
    }
    if (nativeRefs.getGmailSenderStatus) {
      try {
        var nativeSt = nativeRefs.getGmailSenderStatus();
        if (nativeSt && nativeSt.connected) return nativeSt;
      } catch (_) {}
    }
    return {
      connected: false,
      email: '',
      expectedEmail: GMAIL_SENDER_EMAIL,
      connectedAt: 0
    };
  }

  async function standaloneDisconnectGmailSender() {
    clearMemoryToken();
    if (nativeRefs.disconnectGmailSender) {
      await nativeRefs.disconnectGmailSender().catch(function () {});
    }
    try {
      if (firebaseAuthSdkPromise) {
        var sdk = await firebaseAuthSdkPromise;
        var apps = sdk.appMod.getApps();
        for (var i = 0; i < apps.length; i++) {
          if (apps[i] && apps[i].name === 'jiede-gmail-sender') {
            await sdk.authMod.signOut(sdk.authMod.getAuth(apps[i])).catch(function () {});
          }
        }
      }
    } catch (_) {}
  }

  async function standaloneConnectGmailSender() {
    if (!isAdminAuthorized()) {
      throw new Error('Administrator sign-in is required to connect Gmail.');
    }
    helperDiagnostics.lastError = '';
    var cfg = await loadFirebaseConfig();

    // If main bundle has native connect AND backend API works cleanly, prefer native first
    if (nativeRefs.connectGmailSender && helperDiagnostics.backendMode !== 'direct-gmail-fallback') {
      try {
        var nativeRes = await nativeRefs.connectGmailSender();
        if (nativeRes && nativeRes.connected) {
          return nativeRes;
        }
      } catch (nativeErr) {
        var msg = String((nativeErr && nativeErr.message) || '');
        if (!/not ready|unavailable|undefined/i.test(msg)) {
          helperDiagnostics.lastError = msg;
          throw nativeErr;
        }
      }
    }

    try {
      var esmRes = await connectViaFirebaseEsmPopup(cfg);
      helperDiagnostics.helperSource = nativeRefs.connectGmailSender ? 'main-bundle' : 'standalone-firebase-esm';
      return esmRes;
    } catch (err) {
      var code = String((err && err.code) || '');
      var errMsg = String((err && err.message) || '');
      var host = global.location && global.location.hostname ? global.location.hostname : 'www.jiede-edu.com';

      if (code === 'auth/unauthorized-domain' || /unauthorized-domain/i.test(errMsg)) {
        // Attempt GSI token client fallback before failing if authorized-domain blocks Firebase handler
        try {
          var gsiRes = await connectViaGoogleGsiTokenClient(cfg);
          helperDiagnostics.helperSource = 'standalone-gsi';
          return gsiRes;
        } catch (_) {
          var domainErr =
            'Domain "' +
            host +
            '" is not authorized for Google Sign-In yet. Open Firebase Console -> Authentication -> Settings -> Authorized domains and add "' +
            host +
            '".';
          helperDiagnostics.lastError = domainErr;
          throw new Error(domainErr);
        }
      }
      helperDiagnostics.lastError = errMsg || 'Failed to connect jiedeedu@gmail.com.';
      throw err;
    }
  }

  function isNotFoundBackendResult(res) {
    if (!res) return true;
    if (res.isNetworkError || res.isHtml || res.status === 0 || res.status === 404 || res.status === 405) return true;
    var errText = String((res.data && res.data.error) || res.error || '').toLowerCase();
    return !res.ok && (errText === 'not found' || errText.indexOf('http 404') !== -1 || errText.indexOf('http 405') !== -1);
  }

  function isFallbackEligibleBackendResult(res) {
    if (isNotFoundBackendResult(res)) return true;
    if (!res || res.ok) return false;
    // Preserve explicit client-side/server validation errors (HTTP 400) so typos are shown clearly
    if (res.status === 400 && res.data && res.data.error) return false;
    if (res.status === 401 || res.status === 403 || res.status === 408 || res.status === 429 || res.status >= 500) {
      return true;
    }
    return !res.data || typeof res.data !== 'object';
  }

  function workerConfigSupportsEmailApi(cfg) {
    if (!cfg || typeof cfg !== 'object') return false;
    var hasEj = Boolean(
      (typeof cfg.emailjsServiceId === 'string' && cfg.emailjsServiceId.trim()) ||
      (typeof cfg.emailjsTemplateId === 'string' && cfg.emailjsTemplateId.trim()) ||
      (typeof cfg.emailjsPublicKey === 'string' && cfg.emailjsPublicKey.trim())
    );
    var hasBrevo = Boolean(
      (typeof cfg.brevoSenderEmail === 'string' && cfg.brevoSenderEmail.trim()) ||
      cfg.brevoConfigured === true ||
      cfg.hasBrevoApiKey === true
    );
    return hasEj || hasBrevo || cfg.deliveryMode === 'emailjs' || cfg.deliveryMode === 'brevo';
  }

  function workerConfigSupportsMultiTemplates(cfg) {
    return Boolean(cfg && cfg.templates && typeof cfg.templates === 'object' && !Array.isArray(cfg.templates));
  }

  function mergeWithLocalFallbackConfig(serverCfg) {
    var cleanServer = sanitizeConfig(serverCfg);
    var localStored = readLocalJson(FALLBACK_CONFIG_STORAGE_KEY, null);
    if (!localStored || typeof localStored !== 'object') {
      return Object.assign({}, cleanServer, { _savedTo: 'server', _syncWarning: '' });
    }
    var cleanLocal = sanitizeConfig(localStored);
    var serverHasEmailApi = workerConfigSupportsEmailApi(serverCfg);
    var serverHasMultiTemplates = workerConfigSupportsMultiTemplates(serverCfg);
    var localHasEmailApi =
      cleanLocal.deliveryMode === 'emailjs' ||
      cleanLocal.deliveryMode === 'brevo' ||
      Boolean(cleanLocal.emailjsServiceId || cleanLocal.emailjsTemplateId || cleanLocal.emailjsPublicKey || cleanLocal.hasBrevoApiKey);

    // If the Worker response doesn't include Email API fields (older deployment) but local browser saved Email API settings, keep them
    if (!serverHasEmailApi && localHasEmailApi) {
      return Object.assign({}, cleanServer, cleanLocal, {
        _savedTo: 'browser',
        _syncWarning:
          'Cloudflare Worker returned an older template schema. Keeping your Email API settings and custom templates saved locally in this browser.'
      });
    }
    if (!serverHasMultiTemplates && localStored.templates && typeof localStored.templates === 'object') {
      return Object.assign({}, cleanServer, {
        templates: cleanLocal.templates,
        _savedTo: 'browser',
        _syncWarning:
          'Live Worker does not support multi-templates yet. Custom and built-in templates are kept locally in this browser until Worker is updated.'
      });
    }
    return Object.assign({}, cleanServer, { _savedTo: 'server', _syncWarning: '' });
  }

  async function resolveAuthTokenSafe() {
    if (global.LinguaAuth && typeof global.LinguaAuth.getIdToken === 'function') {
      var tok = await global.LinguaAuth.getIdToken().catch(function () {
        return '';
      });
      if (tok) return String(tok).trim();
    }
    try {
      if (global.localStorage) {
        var stored = String(global.localStorage.getItem('linguapath_api_token') || '').trim();
        if (stored) return stored;
      }
    } catch (_) {}
    return '';
  }

  async function backendFetchSafe(path, init, opts) {
    var lb = global.LinguaBackend;
    if (lb && typeof lb.ensureWorkerBaseResolved === 'function') {
      await lb.ensureWorkerBaseResolved(1200).catch(function () {});
    }
    if (lb && typeof lb.apiFetch === 'function') {
      return lb.apiFetch(path, init, opts);
    }
    var tok = await resolveAuthTokenSafe();
    var headers = Object.assign({ 'Content-Type': 'application/json' }, (init && init.headers) || {});
    if (tok && !headers.Authorization) headers.Authorization = 'Bearer ' + tok;
    var reqInit = Object.assign({}, init || {}, { headers: headers, cache: 'no-store' });

    if (lb && typeof lb.fetchApiWithFailover === 'function') {
      try {
        var attempt = await lb.fetchApiWithFailover(path, reqInit, opts || {});
        var res = attempt && attempt.res;
        var parsed = attempt && attempt.parsed;
        var data = parsed ? parsed.data : null;
        var status = res ? Number(res.status || 0) : 0;
        return {
          ok: Boolean(res && res.ok && parsed && !parsed.isHtml),
          status: status,
          isHtml: Boolean(parsed && parsed.isHtml),
          data: data,
          error: (data && (data.error || data.message)) || (parsed && parsed.error) || (!res || !res.ok ? 'HTTP ' + status : '')
        };
      } catch (err) {
        return {
          ok: false,
          status: 0,
          isNetworkError: true,
          isHtml: false,
          data: null,
          error: err && err.message ? err.message : 'Could not reach backend Worker.'
        };
      }
    }

    var targetUrl = lb && typeof lb.apiUrl === 'function' ? lb.apiUrl(path) : path;
    try {
      var r = await fetch(targetUrl, reqInit);
      var ct = '';
      try {
        ct = String((r.headers && r.headers.get && r.headers.get('content-type')) || '').toLowerCase();
      } catch (_) {}
      var rawText = await r.text().catch(function () {
        return '';
      });
      var trimmed = String(rawText || '').trim();
      var isHtml = ct.indexOf('text/html') !== -1 || /^<(?:!doctype|html)/i.test(trimmed);
      var jsonData = null;
      if (!isHtml && trimmed) {
        try {
          jsonData = JSON.parse(trimmed);
        } catch (_) {}
      }
      return {
        ok: Boolean(r.ok && !isHtml),
        status: Number(r.status || 0),
        isHtml: isHtml,
        data: jsonData,
        error:
          (jsonData && (jsonData.error || jsonData.message)) ||
          (isHtml ? 'Received HTML error page instead of JSON API (HTTP ' + r.status + ').' : '') ||
          (!r.ok ? 'HTTP ' + r.status : '')
      };
    } catch (netErr) {
      return {
        ok: false,
        status: 0,
        isNetworkError: true,
        isHtml: false,
        data: null,
        error: netErr && netErr.message ? netErr.message : 'Network error reaching backend.'
      };
    }
  }

  function sanitizeQueueContext(rawCtx) {
    var src = rawCtx && typeof rawCtx === 'object' ? rawCtx : {};
    var out = {};
    if (src.planTitle) out.planTitle = stripHeaderControls(src.planTitle, 160);
    if (src.amountLabel) out.amountLabel = stripHeaderControls(src.amountLabel, 60);
    if (src.expiryDate) out.expiryDate = stripHeaderControls(src.expiryDate, 60);
    if (src.requestId) out.requestId = stripHeaderControls(src.requestId, 80);
    return out;
  }

  function getFallbackQueueWithUsers() {
    var storedMap = readLocalJson(FALLBACK_QUEUE_STORAGE_KEY, {});
    var safeMap = storedMap && typeof storedMap === 'object' ? storedMap : {};
    var st = global.LinguaAuth && typeof global.LinguaAuth.getState === 'function' ? global.LinguaAuth.getState() : null;
    var allUsers = st && Array.isArray(st.allUsers) ? st.allUsers : [];

    var queue = [];
    var seenIds = {};
    for (var i = 0; i < allUsers.length; i++) {
      var u = allUsers[i];
      if (!u || !u.uid || !u.email) continue;
      var email = String(u.email).trim().toLowerCase();
      if (!email || email === GMAIL_SENDER_EMAIL) continue;
      var qid = 'wel_usr_' + String(u.uid);
      seenIds[qid] = true;
      var tracked = safeMap[qid] || {};
      if (tracked.dismissed) continue;
      var status = tracked.status === 'sent' || tracked.status === 'failed' ? tracked.status : 'pending';
      queue.push({
        queueId: qid,
        uid: String(u.uid),
        recipientEmail: email,
        recipientName: String(u.username || email.split('@')[0] || 'Learner'),
        role: u.role === 'teacher' ? 'teacher' : u.role === 'admin' ? 'admin' : 'student',
        templateId: sanitizeTemplateId(tracked.templateId || 'welcome') || 'welcome',
        templateName: stripHeaderControls(tracked.templateName || 'Welcome Email', 80) || 'Welcome Email',
        source: tracked.source || (u.mustChangePassword ? 'admin_create' : 'self_register'),
        context: sanitizeQueueContext(tracked.context),
        status: status,
        gmailMessageId: String(tracked.gmailMessageId || ''),
        errorMessage: String(tracked.errorMessage || ''),
        createdAt: String(u.createdAt || new Date().toISOString()),
        sentAt: String(tracked.sentAt || ''),
        updatedAt: String(tracked.updatedAt || u.updatedAt || u.createdAt || '')
      });
    }
    var extraKeys = Object.keys(safeMap);
    for (var k = 0; k < extraKeys.length; k++) {
      var extraId = extraKeys[k];
      if (seenIds[extraId]) continue;
      var rec = safeMap[extraId];
      if (!rec || typeof rec !== 'object' || rec.dismissed || !rec.recipientEmail) continue;
      var exStatus = rec.status === 'sent' || rec.status === 'failed' ? rec.status : 'pending';
      queue.push({
        queueId: extraId,
        uid: String(rec.uid || ''),
        recipientEmail: String(rec.recipientEmail || '').trim().toLowerCase(),
        recipientName: stripHeaderControls(rec.recipientName || 'Learner', 80) || 'Learner',
        role: rec.role === 'teacher' ? 'teacher' : rec.role === 'admin' ? 'admin' : 'student',
        templateId: sanitizeTemplateId(rec.templateId || 'welcome') || 'welcome',
        templateName: stripHeaderControls(rec.templateName || 'Custom Email', 80) || 'Custom Email',
        source: String(rec.source || 'custom_send'),
        context: sanitizeQueueContext(rec.context),
        status: exStatus,
        gmailMessageId: String(rec.gmailMessageId || ''),
        errorMessage: String(rec.errorMessage || ''),
        createdAt: String(rec.createdAt || rec.updatedAt || new Date().toISOString()),
        sentAt: String(rec.sentAt || ''),
        updatedAt: String(rec.updatedAt || '')
      });
    }
    queue.sort(function (a, b) {
      return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
    });
    return queue;
  }

  function renderWelcomeContent(cfgInput, recipient, optsOrTempPw) {
    var cfg = sanitizeConfig(cfgInput);
    var opts =
      optsOrTempPw && typeof optsOrTempPw === 'object'
        ? optsOrTempPw
        : { temporaryPassword: typeof optsOrTempPw === 'string' ? optsOrTempPw : '' };
    var targetTplId = opts.templateId || (recipient && recipient.templateId) || 'welcome';
    var tpl = resolveTemplateFromConfig(cfg, targetTplId);

    var rName = stripHeaderControls((recipient && (recipient.recipientName || recipient.username)) || 'Learner', 80) || 'Learner';
    var rEmail = stripHeaderControls((recipient && (recipient.recipientEmail || recipient.email)) || '', 160).toLowerCase();
    var roleWord = recipient && recipient.role === 'teacher' ? 'Teacher' : recipient && recipient.role === 'admin' ? 'Admin' : 'Student';
    var loginUrl = sanitizeHttpUrl(tpl.ctaUrl || cfg.ctaUrl, 'https://www.jiede-edu.com');
    var pw = String(opts.temporaryPassword || '').trim().slice(0, 128);
    var mergedCtx = Object.assign(
      {},
      recipient && recipient.context && typeof recipient.context === 'object' ? recipient.context : {},
      opts.context && typeof opts.context === 'object' ? opts.context : {}
    );
    var planTitle = stripHeaderControls(mergedCtx.planTitle || 'Membership Plan', 160);
    var amountLabel = stripHeaderControls(mergedCtx.amountLabel || 'See account billing', 60);
    var expiryDate = stripHeaderControls(mergedCtx.expiryDate || 'Active (No expiry set)', 60);
    var requestId = stripHeaderControls(mergedCtx.requestId || '—', 80);
    var verificationCode = stripHeaderControls(opts.verificationCode || mergedCtx.verificationCode || '', 24);

    var applyTokens = function (s) {
      return String(s || '')
        .replace(/\{\{\s*name\s*\}\}/gi, rName)
        .replace(/\{\{\s*username\s*\}\}/gi, rName)
        .replace(/\{\{\s*email\s*\}\}/gi, rEmail)
        .replace(/\{\{\s*role\s*\}\}/gi, roleWord)
        .replace(/\{\{\s*planTitle\s*\}\}/gi, planTitle)
        .replace(/\{\{\s*amountLabel\s*\}\}/gi, amountLabel)
        .replace(/\{\{\s*expiryDate\s*\}\}/gi, expiryDate)
        .replace(/\{\{\s*requestId\s*\}\}/gi, requestId)
        .replace(/\{\{\s*verificationCode\s*\}\}/gi, verificationCode)
        .replace(/\{\{\s*loginUrl\s*\}\}/gi, loginUrl)
        .replace(/\{\{\s*temporaryPassword\s*\}\}/gi, pw);
    };

    var subject = stripHeaderControls(applyTokens(tpl.subject), 180) || 'Message from JiedeEdu';
    var bodyText = applyTokens(tpl.bodyText);
    if (pw && !/\{\{\s*temporaryPassword\s*\}\}/i.test(tpl.bodyText)) {
      bodyText +=
        '\n\nTemporary Password: ' +
        pw +
        '\nPlease sign in and update your password inside Account -> Profile & Membership.';
    }
    if (verificationCode && !/\{\{\s*verificationCode\s*\}\}/i.test(tpl.bodyText)) {
      bodyText += '\n\nVerification Code: ' + verificationCode;
    }
    var text = tpl.ctaLabel ? bodyText + '\n\n' + tpl.ctaLabel + ': ' + loginUrl : bodyText;

    var blocks = bodyText.split(/\n{2,}/);
    var paragraphsHtml = blocks
      .map(function (block) {
        var lines = block
          .split('\n')
          .map(function (ln) {
            return escapeHtml(ln);
          })
          .join('<br>');
        return '<p style="margin:0 0 14px; color:#1e293b; font-size:15px; line-height:1.65;">' + lines + '</p>';
      })
      .join('');

    var ctaHtml = tpl.ctaLabel
      ? '<div style="margin:24px 0 8px;"><a href="' +
        escapeHtml(loginUrl) +
        '" style="display:inline-block; background:#b91c1c; color:#ffffff; text-decoration:none; font-weight:700; font-size:14px; padding:12px 22px; border-radius:8px;">' +
        escapeHtml(tpl.ctaLabel) +
        '</a></div>'
      : '';

    var html = [
      '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>' + escapeHtml(subject) + '</title></head>',
      '<body style="margin:0; padding:24px 12px; background:#f8fafc; font-family:\'Plus Jakarta Sans\',-apple-system,BlinkMacSystemFont,\'Segoe UI\',sans-serif;">',
      '<div style="max-width:560px; margin:0 auto; background:#ffffff; border:1px solid #e2e8f0; border-radius:12px; overflow:hidden;">',
      '<div style="padding:20px 24px; border-bottom:1px solid #e2e8f0; background:#fff7f5;">',
      '<div style="font-size:12px; font-weight:700; color:#b91c1c; letter-spacing:0.04em;">' + escapeHtml(tpl.senderName) + '</div>',
      '<h1 style="margin:6px 0 0; font-size:20px; line-height:1.35; color:#0f172a;">' + escapeHtml(subject) + '</h1>',
      '</div>',
      '<div style="padding:24px;">' + paragraphsHtml + ctaHtml + '</div>',
      '<div style="padding:14px 24px; border-top:1px solid #e2e8f0; background:#f8fafc; font-size:12px; color:#64748b;">Sent from ' +
        escapeHtml(GMAIL_SENDER_EMAIL) +
        ' · ' +
        escapeHtml(tpl.senderName) +
        '</div></div></body></html>'
    ].join('');

    return {
      templateId: tpl.templateId,
      templateName: tpl.name,
      emailjsTemplateIdOverride: tpl.emailjsTemplateIdOverride || '',
      ctaLabel: tpl.ctaLabel,
      ctaUrl: loginUrl,
      subject: subject,
      text: text,
      html: html,
      senderName: tpl.senderName,
      context: sanitizeQueueContext(mergedCtx)
    };
  }

  function encodeUtf8Base64(str) {
    var bytes = new TextEncoder().encode(String(str || ''));
    var bin = '';
    for (var i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
  }

  function encodeUtf8Base64Url(str) {
    return encodeUtf8Base64(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function encodeRfc2047(str) {
    var clean = stripHeaderControls(str, 240);
    if (!clean) return '';
    if (/^[\x20-\x7e]*$/.test(clean)) return clean;
    return '=?UTF-8?B?' + encodeUtf8Base64(clean) + '?=';
  }

  function buildRawMimeMessage(fromName, toEmail, subject, text, html) {
    var safeTo = stripHeaderControls(toEmail, 160);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(safeTo)) {
      throw new Error('Invalid recipient email address.');
    }
    var boundary = 'jiede_alt_' + Math.random().toString(36).slice(2, 12);
    var textB64 = encodeUtf8Base64(text).replace(/(.{76})/g, '$1\r\n');
    var htmlB64 = encodeUtf8Base64(html).replace(/(.{76})/g, '$1\r\n');
    var mime = [
      'From: ' + encodeRfc2047(fromName || 'JiedeEdu') + ' <' + GMAIL_SENDER_EMAIL + '>',
      'To: <' + safeTo + '>',
      'Subject: ' + encodeRfc2047(subject || 'Welcome to JiedeEdu'),
      'MIME-Version: 1.0',
      'Content-Type: multipart/alternative; boundary="' + boundary + '"',
      '',
      '--' + boundary,
      'Content-Type: text/plain; charset="UTF-8"',
      'Content-Transfer-Encoding: base64',
      '',
      textB64,
      '',
      '--' + boundary,
      'Content-Type: text/html; charset="UTF-8"',
      'Content-Transfer-Encoding: base64',
      '',
      htmlB64,
      '',
      '--' + boundary + '--',
      ''
    ].join('\r\n');
    return encodeUtf8Base64Url(mime);
  }

  async function sendDirectViaGmailRest(accessToken, toEmail, fromName, subject, text, html) {
    var raw = buildRawMimeMessage(fromName, toEmail, subject, text, html);
    var res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + accessToken,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ raw: raw })
    });
    var data = await res.json().catch(function () {
      return {};
    });
    if (!res.ok) {
      var err = new Error((data && data.error && data.error.message) || 'Gmail send failed (HTTP ' + res.status + ').');
      if (res.status === 401) {
        err.code = 'gmail-token-expired';
        await standaloneDisconnectGmailSender();
      }
      throw err;
    }
    return { messageId: String((data && data.id) || '') };
  }

  async function sendDirectViaAppsScriptRelay(relayUrl, relaySecret, toEmail, fromName, subject, text, html) {
    var safeUrl = sanitizeAppsScriptUrl(relayUrl, true);
    var safeSecret = stripHeaderControls(relaySecret, 200);
    if (!safeUrl || !safeSecret) {
      throw new Error('Apps Script Web App URL and shared secret must be configured first.');
    }
    var safeTo = stripHeaderControls(toEmail, 160);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(safeTo)) {
      throw new Error('Invalid recipient email address.');
    }
    var res = await fetch(safeUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        secret: safeSecret,
        to: safeTo,
        senderName: stripHeaderControls(fromName || 'JiedeEdu', 80),
        subject: stripHeaderControls(subject || 'Welcome to JiedeEdu', 180),
        text: String(text || ''),
        html: String(html || ''),
        replyTo: GMAIL_SENDER_EMAIL
      })
    });
    var rawText = await res.text().catch(function () {
      return '';
    });
    var parsed = null;
    try {
      parsed = JSON.parse(rawText);
    } catch (_) {}
    if (!res.ok) {
      throw new Error((parsed && parsed.error) || 'Apps Script relay returned HTTP ' + res.status + '.');
    }
    if (parsed && parsed.ok === false) {
      throw new Error(parsed.error || 'Apps Script relay rejected the request.');
    }
    return { messageId: String((parsed && parsed.id) || 'gas_' + Date.now()) };
  }

  async function sendDirectViaEmailJs(cfg, mailObj) {
    var safeService = stripHeaderControls(cfg && cfg.emailjsServiceId, 120);
    var safeTemplate = stripHeaderControls(
      (mailObj && mailObj.emailjsTemplateIdOverride) || (cfg && cfg.emailjsTemplateId),
      120
    );
    var safePublic = stripHeaderControls(cfg && cfg.emailjsPublicKey, 160);
    if (!safeService || !safeTemplate || !safePublic) {
      throw new Error('Save your EmailJS Service ID, Template ID, and Public Key first.');
    }
    var safeTo = stripHeaderControls(mailObj && mailObj.toEmail, 160);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(safeTo)) {
      throw new Error('Invalid recipient email address.');
    }
    var ctx = (mailObj && mailObj.context && typeof mailObj.context === 'object') ? mailObj.context : {};
    // Note: Do NOT send accessToken (Private Key) from browser calls.
    // Browser EmailJS uses user_id (Public Key) only so it never fails when non-browser API is disabled.
    var payload = {
      service_id: safeService,
      template_id: safeTemplate,
      user_id: safePublic,
      template_params: {
        to_email: safeTo,
        email: safeTo,
        reply_to: GMAIL_SENDER_EMAIL,
        to_name: stripHeaderControls((mailObj && mailObj.toName) || safeTo.split('@')[0] || 'Learner', 80),
        name: stripHeaderControls((mailObj && mailObj.toName) || safeTo.split('@')[0] || 'Learner', 80),
        sender_name: stripHeaderControls((mailObj && mailObj.fromName) || 'JiedeEdu', 80),
        from_name: stripHeaderControls((mailObj && mailObj.fromName) || 'JiedeEdu', 80),
        subject: stripHeaderControls((mailObj && mailObj.subject) || 'Message from JiedeEdu', 180),
        message: String((mailObj && mailObj.text) || ''),
        message_html: String((mailObj && mailObj.html) || ''),
        role: String((mailObj && mailObj.role) || 'Student'),
        cta_label: stripHeaderControls((mailObj && mailObj.ctaLabel !== undefined ? mailObj.ctaLabel : cfg && cfg.ctaLabel) || '', 60),
        cta_url: sanitizeHttpUrl((mailObj && mailObj.ctaUrl) || (cfg && cfg.ctaUrl) || 'https://www.jiede-edu.com'),
        temporary_password: String((mailObj && mailObj.temporaryPassword) || '').slice(0, 128),
        template_key: stripHeaderControls((mailObj && mailObj.templateKey) || 'welcome', 64),
        template_name: stripHeaderControls((mailObj && mailObj.templateName) || 'Welcome Email', 80),
        plan_title: stripHeaderControls(ctx.planTitle || '', 160),
        amount_label: stripHeaderControls(ctx.amountLabel || '', 60),
        expiry_date: stripHeaderControls(ctx.expiryDate || '', 60),
        request_id: stripHeaderControls(ctx.requestId || '', 80),
        verification_code: stripHeaderControls((mailObj && mailObj.verificationCode) || '', 24)
      }
    };
    var res = await fetch('https://api.emailjs.com/api/v1.0/email/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    var respText = await res.text().catch(function () {
      return '';
    });
    if (!res.ok) {
      throw new Error((respText || 'EmailJS returned HTTP ' + res.status + '.').slice(0, 260));
    }
    return { messageId: 'emailjs_' + Date.now() };
  }

  async function sendDirectViaBrevo(cfg, mailObj) {
    var safeSender = sanitizeOptionalEmail((cfg && cfg.brevoSenderEmail) || GMAIL_SENDER_EMAIL, GMAIL_SENDER_EMAIL);
    if (!memFallbackBrevoApiKey || !safeSender) {
      throw new Error('Save your Brevo API Key and verified sender email first.');
    }
    var safeTo = stripHeaderControls(mailObj && mailObj.toEmail, 160);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(safeTo)) {
      throw new Error('Invalid recipient email address.');
    }
    var safeFromName = stripHeaderControls((mailObj && mailObj.fromName) || 'JiedeEdu', 80);
    var res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        'api-key': memFallbackBrevoApiKey
      },
      body: JSON.stringify({
        sender: { name: safeFromName, email: safeSender },
        to: [{ email: safeTo, name: stripHeaderControls((mailObj && mailObj.toName) || 'Learner', 80) }],
        replyTo: { email: GMAIL_SENDER_EMAIL, name: safeFromName },
        subject: stripHeaderControls((mailObj && mailObj.subject) || 'Welcome to JiedeEdu', 180),
        textContent: String((mailObj && mailObj.text) || ''),
        htmlContent: String((mailObj && mailObj.html) || '')
      })
    });
    var data = await res.json().catch(function () {
      return {};
    });
    if (!res.ok) {
      throw new Error((data && (data.message || data.error)) || 'Brevo API returned HTTP ' + res.status + '.');
    }
    return { messageId: String((data && data.messageId) || 'brevo_' + Date.now()) };
  }

  async function standaloneFetchWelcomeEmailState() {
    if (!isAdminAuthorized()) throw new Error('Administrator access required.');
    helperDiagnostics.lastCheckedAt = Date.now();
    var res = await backendFetchSafe('/api/admin/welcome-email', { method: 'GET' });
    if (res && res.ok && res.data && res.data.success) {
      helperDiagnostics.backendMode = 'backend-api';
      var mergedCfg = mergeWithLocalFallbackConfig(res.data.config || getDefaultConfig());
      helperDiagnostics.lastSyncTarget = mergedCfg._savedTo || 'server';
      helperDiagnostics.lastSyncWarning = mergedCfg._syncWarning || '';
      return {
        config: mergedCfg,
        queue: Array.isArray(res.data.queue) ? res.data.queue : [],
        pendingCount: Number(res.data.pendingCount || 0),
        gmailStatus: getCombinedGmailSenderStatus()
      };
    }
    if (!isFallbackEligibleBackendResult(res)) {
      throw new Error((res && res.data && res.data.error) || (res && res.error) || 'Failed to load welcome email settings.');
    }

    // Fallback when Worker cannot be reached or rejects the cross-domain token
    helperDiagnostics.backendMode = 'direct-gmail-fallback';
    helperDiagnostics.lastSyncTarget = 'browser';
    helperDiagnostics.lastSyncWarning = (res && res.error) || 'Using browser-local welcome email settings.';
    var savedCfg = Object.assign({}, sanitizeConfig(readLocalJson(FALLBACK_CONFIG_STORAGE_KEY, getDefaultConfig())), {
      _savedTo: 'browser',
      _syncWarning: helperDiagnostics.lastSyncWarning
    });
    var queue = getFallbackQueueWithUsers();
    return {
      config: savedCfg,
      queue: queue,
      pendingCount: queue.filter(function (q) {
        return q.status === 'pending';
      }).length,
      gmailStatus: getCombinedGmailSenderStatus()
    };
  }

  async function standaloneSaveWelcomeEmailConfig(config) {
    if (!isAdminAuthorized()) throw new Error('Administrator access required.');
    var input = config && typeof config === 'object' ? config : {};
    var requestedMode = normalizeDeliveryMode(input.deliveryMode);
    var rawAppsUrl = typeof input.appsScriptUrl === 'string' ? input.appsScriptUrl.trim() : '';
    var isAppsPlaceholder = /^\(configured via/i.test(rawAppsUrl);
    if (requestedMode === 'apps_script' && rawAppsUrl && !isAppsPlaceholder) {
      sanitizeAppsScriptUrl(rawAppsUrl, true);
    }

    var sanitizedInput = Object.assign({}, input);
    if (isAppsPlaceholder || (requestedMode !== 'apps_script' && rawAppsUrl && !sanitizeAppsScriptUrl(rawAppsUrl, false))) {
      sanitizedInput.appsScriptUrl = '';
    }

    var payload = Object.assign({}, sanitizeConfig(sanitizedInput));
    if (typeof input.appsScriptSecret === 'string' && input.appsScriptSecret.trim()) {
      payload.appsScriptSecret = stripHeaderControls(input.appsScriptSecret, 200);
    } else if (input.clearAppsScriptSecret === true) {
      payload.clearAppsScriptSecret = true;
    }
    if (typeof input.emailjsPrivateKey === 'string' && input.emailjsPrivateKey.trim()) {
      payload.emailjsPrivateKey = stripHeaderControls(input.emailjsPrivateKey, 200);
    } else if (input.clearEmailjsPrivateKey === true) {
      payload.clearEmailjsPrivateKey = true;
    }
    if (typeof input.brevoApiKey === 'string' && input.brevoApiKey.trim()) {
      payload.brevoApiKey = stripHeaderControls(input.brevoApiKey, 240);
    } else if (input.clearBrevoApiKey === true) {
      payload.clearBrevoApiKey = true;
    }

    if (payload.appsScriptSecret) memFallbackRelaySecret = payload.appsScriptSecret;
    else if (payload.clearAppsScriptSecret) memFallbackRelaySecret = '';
    if (payload.emailjsPrivateKey) memFallbackEmailjsPrivateKey = payload.emailjsPrivateKey;
    else if (payload.clearEmailjsPrivateKey) memFallbackEmailjsPrivateKey = '';
    if (payload.brevoApiKey) memFallbackBrevoApiKey = payload.brevoApiKey;
    else if (payload.clearBrevoApiKey) memFallbackBrevoApiKey = '';

    var publicLocal = sanitizeConfig({
      enabled: payload.enabled,
      deliveryMode: payload.deliveryMode,
      autoSendOnRegister: payload.autoSendOnRegister,
      appsScriptUrl: payload.appsScriptUrl,
      hasAppsScriptSecret: Boolean(memFallbackRelaySecret),
      relayConfigured: Boolean(payload.appsScriptUrl && memFallbackRelaySecret),
      emailjsServiceId: payload.emailjsServiceId,
      emailjsTemplateId: payload.emailjsTemplateId,
      emailjsPublicKey: payload.emailjsPublicKey,
      hasEmailjsPrivateKey: payload.clearEmailjsPrivateKey ? false : Boolean(memFallbackEmailjsPrivateKey || input.hasEmailjsPrivateKey),
      emailjsConfigured: Boolean(payload.emailjsServiceId && payload.emailjsTemplateId && payload.emailjsPublicKey),
      brevoSenderEmail: payload.brevoSenderEmail,
      hasBrevoApiKey: payload.clearBrevoApiKey ? false : Boolean(memFallbackBrevoApiKey || input.hasBrevoApiKey),
      brevoConfigured: Boolean((memFallbackBrevoApiKey || input.hasBrevoApiKey) && payload.brevoSenderEmail),
      senderName: payload.senderName,
      subject: payload.subject,
      bodyText: payload.bodyText,
      ctaLabel: payload.ctaLabel,
      ctaUrl: payload.ctaUrl,
      templates: payload.templates
    });

    var res = await backendFetchSafe('/api/admin/welcome-email/config', {
      method: 'PUT',
      body: JSON.stringify(payload)
    });

    if (res && res.ok && res.data && res.data.success && res.data.config) {
      var serverCfg = res.data.config;
      var wantsEmailApi = payload.deliveryMode === 'emailjs' || payload.deliveryMode === 'brevo';
      var serverDroppedEmailApi =
        wantsEmailApi && (!workerConfigSupportsEmailApi(serverCfg) || normalizeDeliveryMode(serverCfg.deliveryMode) !== payload.deliveryMode);
      var sentCustomOrExtraTpls = Boolean(
        payload.templates &&
          Object.keys(payload.templates).some(function (k) {
            return k !== 'welcome';
          })
      );
      var serverDroppedTemplates = sentCustomOrExtraTpls && !workerConfigSupportsMultiTemplates(serverCfg);

      if (serverDroppedEmailApi || serverDroppedTemplates) {
        writeLocalJson(FALLBACK_CONFIG_STORAGE_KEY, publicLocal);
        helperDiagnostics.backendMode = serverDroppedEmailApi ? 'direct-gmail-fallback' : 'backend-api';
        helperDiagnostics.lastSyncTarget = 'browser';
        helperDiagnostics.lastSyncWarning = serverDroppedEmailApi
          ? 'Live Worker returned an older schema without Email API fields. Auto-saved Email API settings and templates in this browser so you can test and send now.'
          : 'Live Worker returned an older single-template schema. Additional and custom templates were saved in this browser until Worker is redeployed.';
        return Object.assign({}, sanitizeConfig(serverCfg), publicLocal, {
          savedTo: 'browser',
          _savedTo: 'browser',
          _syncWarning: helperDiagnostics.lastSyncWarning
        });
      }

      // Mirror non-secret server config locally so reload/offline fallback stays up to date
      var cleanServerPublic = sanitizeConfig(serverCfg);
      writeLocalJson(FALLBACK_CONFIG_STORAGE_KEY, cleanServerPublic);
      helperDiagnostics.backendMode = 'backend-api';
      helperDiagnostics.lastSyncTarget = 'server';
      helperDiagnostics.lastSyncWarning = '';
      return Object.assign({}, cleanServerPublic, {
        savedTo: 'server',
        _savedTo: 'server',
        _syncWarning: ''
      });
    }

    if (res && res.status === 400 && res.data && res.data.error) {
      throw new Error(res.data.error);
    }

    var warnReason =
      (res && res.error) ||
      (res && res.status ? 'Backend returned HTTP ' + res.status : 'Backend Worker could not be reached.');
    helperDiagnostics.backendMode = 'direct-gmail-fallback';
    helperDiagnostics.lastSyncTarget = 'browser';
    helperDiagnostics.lastSyncWarning = warnReason;
    helperDiagnostics.lastError = warnReason;
    writeLocalJson(FALLBACK_CONFIG_STORAGE_KEY, publicLocal);
    return Object.assign({}, publicLocal, {
      savedTo: 'browser',
      _savedTo: 'browser',
      _syncWarning: warnReason
    });
  }

  function isEmailjsApiDisabledResult(res, deliveryMode) {
    if (deliveryMode !== 'emailjs' || !res || res.ok) return false;
    var errText = String((res.data && res.data.error) || res.error || '');
    return Boolean(
      (res.data && res.data.code === 'emailjs-api-disabled') ||
        /api access is disabled|hybrid api access|non-browser|private key was provided/i.test(errText)
    );
  }

  async function standaloneSendWelcomeEmailViaGmail(params) {
    if (!isAdminAuthorized()) throw new Error('Administrator access required.');
    var p = params || {};
    var savedCfg = sanitizeConfig(readLocalJson(FALLBACK_CONFIG_STORAGE_KEY, getDefaultConfig()));
    var overrideCfg = p.configOverride ? sanitizeConfig(p.configOverride) : savedCfg;
    var deliveryMode = normalizeDeliveryMode(p.deliveryMode || overrideCfg.deliveryMode);
    var requestedTemplateId = sanitizeTemplateId(p.templateId || 'welcome') || 'welcome';

    var status = getCombinedGmailSenderStatus();
    if (deliveryMode === 'gmail_oauth' && !status.connected) {
      var notConnErr = new Error('Please connect ' + GMAIL_SENDER_EMAIL + ' using Sign in with Google first.');
      notConnErr.code = 'gmail-not-connected';
      throw notConnErr;
    }

    var forceBrowserKeyFreeEmailJsRetry = false;
    var serverQueueSnapshot = null;
    var serverResultsSnapshot = null;

    // Try backend / Worker API first (supports EmailJS, Brevo, Apps Script, and Gmail OAuth)
    if (helperDiagnostics.backendMode !== 'direct-gmail-fallback') {
      var sendHeaders = memAccessToken ? { 'X-Gmail-Authorization': 'Bearer ' + memAccessToken } : {};
      var res = await backendFetchSafe(
        '/api/admin/welcome-email/send',
        {
          method: 'POST',
          headers: sendHeaders,
          body: JSON.stringify(p)
        },
        { retries: 0, timeoutMs: 30000 }
      );
      if (res && res.ok && (res.data?.success || Number(res.data?.sentCount || 0) > 0)) {
        helperDiagnostics.backendMode = 'backend-api';
        return res.data;
      }
      if (isEmailjsApiDisabledResult(res, deliveryMode)) {
        // Server attempted EmailJS with a Private Key while non-browser API is disabled in EmailJS Security.
        // Retry automatically from the browser without any Private Key (accessToken omitted).
        forceBrowserKeyFreeEmailJsRetry = true;
        if (res.data && Array.isArray(res.data.queue)) serverQueueSnapshot = res.data.queue;
        if (res.data && Array.isArray(res.data.results)) serverResultsSnapshot = res.data.results;
      } else {
        var olderWorkerEmailApiMismatch =
          (deliveryMode === 'emailjs' || deliveryMode === 'brevo') &&
          res &&
          res.data &&
          res.data.code === 'apps-script-not-configured';
        if (!isFallbackEligibleBackendResult(res) && !olderWorkerEmailApiMismatch) {
          if (res && (res.status === 401 || (res.data && (res.data.code === 'gmail-token-expired' || res.data.code === 'gmail-token-missing')))) {
            await standaloneDisconnectGmailSender();
          }
          throw new Error((res && res.data && res.data.error) || (res && res.error) || 'Failed to send email.');
        }
        helperDiagnostics.backendMode = 'direct-gmail-fallback';
      }
    }

    var activeCfg = sanitizeConfig(p.configOverride || readLocalJson(FALLBACK_CONFIG_STORAGE_KEY, getDefaultConfig()));
    if (deliveryMode === 'emailjs') {
      if (!activeCfg.emailjsServiceId || !activeCfg.emailjsTemplateId || !activeCfg.emailjsPublicKey) {
        throw new Error('Save your EmailJS Service ID, Template ID, and Public Key first.');
      }
    } else if (deliveryMode === 'brevo') {
      if (!memFallbackBrevoApiKey || !activeCfg.brevoSenderEmail) {
        throw new Error('Save your Brevo API Key and verified sender email first.');
      }
    } else if (deliveryMode === 'apps_script') {
      if (!activeCfg.appsScriptUrl || !memFallbackRelaySecret) {
        throw new Error('Save your Apps Script Web App URL and shared secret first before sending via fallback relay.');
      }
    } else if (!memAccessToken) {
      await standaloneDisconnectGmailSender();
      throw new Error('Please click Sign in with Google and choose ' + GMAIL_SENDER_EMAIL + ', or switch to Email API above.');
    }

    var dispatchMail = function (mailObj) {
      if (deliveryMode === 'emailjs') {
        return sendDirectViaEmailJs(activeCfg, mailObj);
      }
      if (deliveryMode === 'brevo') {
        return sendDirectViaBrevo(activeCfg, mailObj);
      }
      if (deliveryMode === 'apps_script') {
        return sendDirectViaAppsScriptRelay(
          activeCfg.appsScriptUrl,
          memFallbackRelaySecret,
          mailObj.toEmail,
          mailObj.fromName,
          mailObj.subject,
          mailObj.text,
          mailObj.html
        );
      }
      return sendDirectViaGmailRest(memAccessToken, mailObj.toEmail, mailObj.fromName, mailObj.subject, mailObj.text, mailObj.html);
    };

    if (p.mode === 'test') {
      var toTest = String(p.testEmail || '').trim().toLowerCase();
      var testName = String(p.testName || 'Test Learner').trim();
      var testCtx =
        p.context && typeof p.context === 'object'
          ? p.context
          : {
              planTitle: 'HSK 2 Course Pass',
              amountLabel: '280,000 Kyat / course',
              expiryDate: '2027-06-30',
              requestId: 'req_sample_01'
            };
      var renderedTest = renderWelcomeContent(
        activeCfg,
        { recipientEmail: toTest, recipientName: testName, role: 'student', templateId: requestedTemplateId },
        {
          templateId: requestedTemplateId,
          temporaryPassword: '',
          verificationCode: requestedTemplateId === 'email_verification' ? '482915' : '',
          context: testCtx
        }
      );
      var sentTest = await dispatchMail({
        toEmail: toTest,
        toName: testName,
        fromName: renderedTest.senderName,
        subject: '[Test] ' + renderedTest.subject,
        text: renderedTest.text,
        html: renderedTest.html,
        role: 'Student',
        ctaLabel: renderedTest.ctaLabel,
        ctaUrl: renderedTest.ctaUrl,
        templateKey: renderedTest.templateId,
        templateName: renderedTest.templateName,
        emailjsTemplateIdOverride: renderedTest.emailjsTemplateIdOverride,
        context: renderedTest.context,
        verificationCode: requestedTemplateId === 'email_verification' ? '482915' : '',
        temporaryPassword: ''
      });
      return {
        success: true,
        mode: 'test',
        templateId: renderedTest.templateId,
        deliveryMethod: deliveryMode,
        sentCount: 1,
        failedCount: 0,
        toEmail: toTest,
        messageId: sentTest.messageId,
        retriedInBrowserKeyFree: forceBrowserKeyFreeEmailJsRetry
      };
    }

    var syncServerMarkSent = async function (sentResults) {
      if (!forceBrowserKeyFreeEmailJsRetry || !sentResults || sentResults.length === 0) return null;
      var sentItems = sentResults
        .filter(function (r) {
          return r && r.status === 'sent' && r.queueId;
        })
        .map(function (r) {
          return { queueId: r.queueId, messageId: r.messageId };
        });
      if (sentItems.length === 0) return null;
      var markRes = await backendFetchSafe('/api/admin/welcome-email/mark-sent', {
        method: 'POST',
        body: JSON.stringify({ items: sentItems })
      });
      if (markRes && markRes.ok && markRes.data && markRes.data.success) {
        return markRes.data;
      }
      return null;
    };

    if (p.mode === 'template_send') {
      var rawRecipients = Array.isArray(p.recipients) ? p.recipients : [];
      var cleanRecipients = [];
      for (var ri = 0; ri < rawRecipients.length && cleanRecipients.length < 50; ri++) {
        var rr = rawRecipients[ri];
        var rEmail = stripHeaderControls((rr && (rr.recipientEmail || rr.email)) || '', 160).toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rEmail)) continue;
        cleanRecipients.push({
          uid: stripHeaderControls((rr && rr.uid) || '', 128),
          recipientEmail: rEmail,
          recipientName: stripHeaderControls((rr && (rr.recipientName || rr.username)) || rEmail.split('@')[0] || 'Learner', 80) || 'Learner',
          role: rr && rr.role === 'teacher' ? 'teacher' : rr && rr.role === 'admin' ? 'admin' : 'student'
        });
      }
      if (cleanRecipients.length === 0) {
        throw new Error('Select or enter at least one valid recipient email.');
      }
      var tpl = resolveTemplateFromConfig(activeCfg, requestedTemplateId);
      var customCtx = sanitizeQueueContext(p.context);
      var tplStoredMap = readLocalJson(FALLBACK_QUEUE_STORAGE_KEY, {});
      var tplSafeMap = tplStoredMap && typeof tplStoredMap === 'object' ? tplStoredMap : {};
      var tplSentCount = 0;
      var tplFailedCount = 0;
      var tplResults = [];

      for (var ti = 0; ti < cleanRecipients.length; ti++) {
        var rec = cleanRecipients[ti];
        var matchedServerRes =
          serverResultsSnapshot && serverResultsSnapshot[ti] && serverResultsSnapshot[ti].queueId
            ? serverResultsSnapshot[ti]
            : null;
        var qid = matchedServerRes ? matchedServerRes.queueId : 'wel_loc_' + Date.now() + '_' + ti;
        var nowTplIso = new Date().toISOString();
        try {
          var renderedTpl = renderWelcomeContent(activeCfg, rec, {
            templateId: tpl.templateId,
            context: customCtx
          });
          var sentTpl = await dispatchMail({
            toEmail: rec.recipientEmail,
            toName: rec.recipientName,
            fromName: renderedTpl.senderName,
            subject: renderedTpl.subject,
            text: renderedTpl.text,
            html: renderedTpl.html,
            role: rec.role,
            ctaLabel: renderedTpl.ctaLabel,
            ctaUrl: renderedTpl.ctaUrl,
            templateKey: renderedTpl.templateId,
            templateName: renderedTpl.templateName,
            emailjsTemplateIdOverride: renderedTpl.emailjsTemplateIdOverride,
            context: renderedTpl.context,
            temporaryPassword: ''
          });
          tplSafeMap[qid] = {
            uid: rec.uid,
            recipientEmail: rec.recipientEmail,
            recipientName: rec.recipientName,
            role: rec.role,
            templateId: tpl.templateId,
            templateName: tpl.name,
            source: tpl.templateId === 'email_verification' ? 'email_verification' : 'custom_send',
            context: customCtx,
            status: 'sent',
            gmailMessageId: sentTpl.messageId,
            errorMessage: '',
            createdAt: nowTplIso,
            sentAt: nowTplIso,
            updatedAt: nowTplIso
          };
          tplSentCount += 1;
          tplResults.push({ queueId: qid, recipientEmail: rec.recipientEmail, status: 'sent', messageId: sentTpl.messageId });
        } catch (tplErr) {
          if (tplErr && tplErr.code === 'gmail-token-expired') {
            writeLocalJson(FALLBACK_QUEUE_STORAGE_KEY, tplSafeMap);
            throw tplErr;
          }
          var errMsg = String((tplErr && tplErr.message) || 'Email send failed.').slice(0, 300);
          tplSafeMap[qid] = {
            uid: rec.uid,
            recipientEmail: rec.recipientEmail,
            recipientName: rec.recipientName,
            role: rec.role,
            templateId: tpl.templateId,
            templateName: tpl.name,
            source: tpl.templateId === 'email_verification' ? 'email_verification' : 'custom_send',
            context: customCtx,
            status: 'failed',
            errorMessage: errMsg,
            createdAt: nowTplIso,
            updatedAt: nowTplIso
          };
          tplFailedCount += 1;
          tplResults.push({ queueId: qid, recipientEmail: rec.recipientEmail, status: 'failed', error: errMsg });
        }
      }
      if (!forceBrowserKeyFreeEmailJsRetry) {
        writeLocalJson(FALLBACK_QUEUE_STORAGE_KEY, tplSafeMap);
      }
      var markTplOut = await syncServerMarkSent(tplResults);
      var outTplQueue = markTplOut && Array.isArray(markTplOut.queue)
        ? markTplOut.queue
        : serverQueueSnapshot || getFallbackQueueWithUsers();
      return {
        success: tplSentCount > 0 || tplFailedCount === 0,
        mode: 'template_send',
        templateId: tpl.templateId,
        deliveryMethod: deliveryMode,
        sentCount: tplSentCount,
        failedCount: tplFailedCount,
        results: tplResults,
        queue: outTplQueue,
        pendingCount:
          markTplOut && typeof markTplOut.pendingCount === 'number'
            ? markTplOut.pendingCount
            : outTplQueue.filter(function (q) {
                return q.status === 'pending';
              }).length,
        retriedInBrowserKeyFree: forceBrowserKeyFreeEmailJsRetry
      };
    }

    var allQueue = serverQueueSnapshot || getFallbackQueueWithUsers();
    var reqIds = Array.isArray(p.queueIds) ? p.queueIds : [];
    var targets = allQueue.filter(function (item) {
      if (reqIds.length > 0) return reqIds.indexOf(item.queueId) !== -1;
      return item.status === 'pending';
    });
    if (targets.length === 0) {
      throw new Error('No matching pending emails found.');
    }

    var storedMap = readLocalJson(FALLBACK_QUEUE_STORAGE_KEY, {});
    var safeMap = storedMap && typeof storedMap === 'object' ? storedMap : {};
    var sentCount = 0;
    var failedCount = 0;
    var results = [];
    for (var i = 0; i < targets.slice(0, 50).length; i++) {
      var item = targets[i];
      var nowIso = new Date().toISOString();
      try {
        var tempPw = p.mode === 'single' ? p.temporaryPassword : '';
        var rendered = renderWelcomeContent(activeCfg, item, {
          templateId: item.templateId || requestedTemplateId || 'welcome',
          temporaryPassword: tempPw,
          context: item.context
        });
        var sent = await dispatchMail({
          toEmail: item.recipientEmail,
          toName: item.recipientName,
          fromName: rendered.senderName,
          subject: rendered.subject,
          text: rendered.text,
          html: rendered.html,
          role: item.role,
          ctaLabel: rendered.ctaLabel,
          ctaUrl: rendered.ctaUrl,
          templateKey: rendered.templateId,
          templateName: rendered.templateName,
          emailjsTemplateIdOverride: rendered.emailjsTemplateIdOverride,
          context: rendered.context,
          temporaryPassword: tempPw
        });
        safeMap[item.queueId] = Object.assign({}, safeMap[item.queueId] || {}, {
          templateId: rendered.templateId,
          templateName: rendered.templateName,
          status: 'sent',
          gmailMessageId: sent.messageId,
          errorMessage: '',
          sentAt: nowIso,
          updatedAt: nowIso
        });
        sentCount += 1;
        results.push({ queueId: item.queueId, recipientEmail: item.recipientEmail, status: 'sent', messageId: sent.messageId });
      } catch (err) {
        if (err && err.code === 'gmail-token-expired') {
          if (!forceBrowserKeyFreeEmailJsRetry) writeLocalJson(FALLBACK_QUEUE_STORAGE_KEY, safeMap);
          throw err;
        }
        safeMap[item.queueId] = Object.assign({}, safeMap[item.queueId] || {}, {
          status: 'failed',
          errorMessage: String((err && err.message) || 'Email send failed.').slice(0, 300),
          updatedAt: nowIso
        });
        failedCount += 1;
        results.push({ queueId: item.queueId, recipientEmail: item.recipientEmail, status: 'failed', error: safeMap[item.queueId].errorMessage });
      }
    }
    if (!forceBrowserKeyFreeEmailJsRetry) {
      writeLocalJson(FALLBACK_QUEUE_STORAGE_KEY, safeMap);
    }
    var markOut = await syncServerMarkSent(results);
    var nextQueue = markOut && Array.isArray(markOut.queue) ? markOut.queue : getFallbackQueueWithUsers();
    return {
      success: sentCount > 0 || failedCount === 0,
      mode: p.mode || 'batch',
      deliveryMethod: deliveryMode,
      sentCount: sentCount,
      failedCount: failedCount,
      results: results,
      queue: nextQueue,
      pendingCount:
        markOut && typeof markOut.pendingCount === 'number'
          ? markOut.pendingCount
          : nextQueue.filter(function (q) {
              return q.status === 'pending';
            }).length,
      retriedInBrowserKeyFree: forceBrowserKeyFreeEmailJsRetry
    };
  }

  async function standaloneDismissWelcomeEmailQueueItems(queueIds) {
    if (!isAdminAuthorized()) throw new Error('Administrator access required.');
    var ids = Array.isArray(queueIds) ? queueIds.filter(Boolean) : [];
    var res = await backendFetchSafe('/api/admin/welcome-email/dismiss', {
      method: 'POST',
      body: JSON.stringify({ queueIds: ids })
    });
    if (res && res.ok && res.data && res.data.success) {
      helperDiagnostics.backendMode = 'backend-api';
      return res.data;
    }
    if (!isFallbackEligibleBackendResult(res)) {
      throw new Error((res && res.data && res.data.error) || (res && res.error) || 'Failed to remove welcome email queue items.');
    }
    helperDiagnostics.backendMode = 'direct-gmail-fallback';
    var storedMap = readLocalJson(FALLBACK_QUEUE_STORAGE_KEY, {});
    var safeMap = storedMap && typeof storedMap === 'object' ? storedMap : {};
    for (var i = 0; i < ids.length; i++) {
      safeMap[ids[i]] = Object.assign({}, safeMap[ids[i]] || {}, { dismissed: true, updatedAt: new Date().toISOString() });
    }
    writeLocalJson(FALLBACK_QUEUE_STORAGE_KEY, safeMap);
    var nextQueue = getFallbackQueueWithUsers();
    return {
      success: true,
      queue: nextQueue,
      pendingCount: nextQueue.filter(function (q) {
        return q.status === 'pending';
      }).length
    };
  }

  function install(targetApi) {
    var api = targetApi || global.LinguaAuth;
    if (!api || typeof api !== 'object') return false;

    if (!nativeRefs.captured) {
      nativeRefs.captured = true;
      nativeRefs.getGmailSenderStatus = typeof api.getGmailSenderStatus === 'function' ? api.getGmailSenderStatus : null;
      nativeRefs.connectGmailSender = typeof api.connectGmailSender === 'function' ? api.connectGmailSender : null;
      nativeRefs.disconnectGmailSender = typeof api.disconnectGmailSender === 'function' ? api.disconnectGmailSender : null;
      nativeRefs.fetchWelcomeEmailState = typeof api.fetchWelcomeEmailState === 'function' ? api.fetchWelcomeEmailState : null;
      nativeRefs.saveWelcomeEmailConfig = typeof api.saveWelcomeEmailConfig === 'function' ? api.saveWelcomeEmailConfig : null;
      nativeRefs.sendWelcomeEmailViaGmail = typeof api.sendWelcomeEmailViaGmail === 'function' ? api.sendWelcomeEmailViaGmail : null;
      nativeRefs.dismissWelcomeEmailQueueItems =
        typeof api.dismissWelcomeEmailQueueItems === 'function' ? api.dismissWelcomeEmailQueueItems : null;

      helperDiagnostics.helperSource = nativeRefs.connectGmailSender ? 'main-bundle' : 'standalone-recovery';
      if (typeof api.logout === 'function' && !api.__welcomeLogoutWrapped) {
        var origLogout = api.logout;
        api.__welcomeLogoutWrapped = true;
        api.logout = async function () {
          clearMemoryToken();
          return origLogout.apply(this, arguments);
        };
      }
    }

    api.getGmailSenderStatus = getCombinedGmailSenderStatus;
    api.connectGmailSender = standaloneConnectGmailSender;
    api.disconnectGmailSender = standaloneDisconnectGmailSender;
    api.fetchWelcomeEmailState = standaloneFetchWelcomeEmailState;
    api.saveWelcomeEmailConfig = standaloneSaveWelcomeEmailConfig;
    api.sendWelcomeEmailViaGmail = standaloneSendWelcomeEmailViaGmail;
    api.dismissWelcomeEmailQueueItems = standaloneDismissWelcomeEmailQueueItems;
    api.__welcomeHelperInstalled = true;
    return true;
  }

  function getDiagnostics() {
    var st = getCombinedGmailSenderStatus();
    var host = global.location && global.location.hostname ? global.location.hostname : '';
    var origin = global.location && global.location.origin ? global.location.origin : '';
    return {
      host: host,
      origin: origin,
      isCustomDomain: /(^|\.)jiede-edu\.com$/i.test(host),
      helperReady: Boolean(global.LinguaAuth && typeof global.LinguaAuth.connectGmailSender === 'function'),
      helperSource: helperDiagnostics.helperSource,
      mainBundleHasNativeGmail: Boolean(nativeRefs.connectGmailSender),
      backendMode: helperDiagnostics.backendMode,
      lastSyncTarget: helperDiagnostics.lastSyncTarget,
      lastSyncWarning: helperDiagnostics.lastSyncWarning,
      firebaseConfigLoaded: helperDiagnostics.firebaseConfigLoaded,
      oAuthClientIdPresent: helperDiagnostics.oAuthClientIdPresent,
      authDomain: helperDiagnostics.authDomain,
      connected: st.connected,
      connectedEmail: st.email || '',
      expectedEmail: GMAIL_SENDER_EMAIL,
      lastError: helperDiagnostics.lastError
    };
  }

  global.LinguaWelcomeHelper = {
    install: install,
    getDiagnostics: getDiagnostics,
    generateRelaySecret: generateRelaySecret,
    buildAppsScriptSnippet: buildAppsScriptSnippet,
    getDefaultEmailTemplates: getDefaultEmailTemplates,
    sanitizeTemplateId: sanitizeTemplateId,
    sanitizeConfig: sanitizeConfig,
    resolveTemplateFromConfig: resolveTemplateFromConfig,
    renderWelcomeContent: renderWelcomeContent,
    getGmailSenderStatus: getCombinedGmailSenderStatus,
    connectGmailSender: standaloneConnectGmailSender,
    disconnectGmailSender: standaloneDisconnectGmailSender,
    fetchWelcomeEmailState: standaloneFetchWelcomeEmailState,
    saveWelcomeEmailConfig: standaloneSaveWelcomeEmailConfig,
    sendWelcomeEmailViaGmail: standaloneSendWelcomeEmailViaGmail,
    dismissWelcomeEmailQueueItems: standaloneDismissWelcomeEmailQueueItems
  };

  // Pre-warm Firebase public config metadata for instant popup readiness & diagnostics
  void loadFirebaseConfig().catch(function () {});

  if (!install(global.LinguaAuth)) {
    var attempts = 0;
    var timer = setInterval(function () {
      attempts += 1;
      if (install(global.LinguaAuth) || attempts > 150) {
        clearInterval(timer);
      }
    }, 60);
  }
  if (typeof global.addEventListener === 'function') {
    global.addEventListener('linguapath-firebase-ready', function () {
      install(global.LinguaAuth);
    });
  }
})(typeof window !== 'undefined' ? window : globalThis);
