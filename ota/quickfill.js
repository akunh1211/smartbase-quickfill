// ==UserScript==
// @name         SmartBase מילוי מהיר לכרטיס עבודה
// @namespace    https://smartbase-quickfill.local/
// @version      3.6.5-test
// @description  מילוי מהיר של כרטיסי עבודה ב-SmartBase: חיפוש והשלמה אוטומטית, אישור וחתימה יציבים בשלב 3, מעקב חתימות ברקע גם במסך נעול, GPS וסגירה מהירה.
// @author       SmartBase QuickFill
// @downloadURL  https://raw.githubusercontent.com/akunh1211/smartbase-quickfill/fixes/smartbase-quickfill.user.js
// @updateURL    https://raw.githubusercontent.com/akunh1211/smartbase-quickfill/fixes/smartbase-quickfill.user.js
// @match        https://smartbase.digital.idf.il/*
// @match        *://*.smartbase.digital.idf.il/*
// @match        *://*/*smartbase*
// @match        file:///*smartbase*.html
// @match        file:///android_asset/simulator.html*
// @grant        GM_getValue
// @grant        GM_setValue
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  const SCRIPT_VERSION = '3.6.5-test';

  // SESSION-RECORDER-BEGIN
  // In-memory ring buffer of what happened in this session, for support. Never persisted.
  // Privacy: no names, no phones, IDs/long digit runs masked to the last 3 digits; only element ids, step names and masked messages.
  const SESSION_REC_MAX_EVENTS = 400;
  const SESSION_REC_MAX_CHARS = 48000;
  const sessionRec = [];
  const sessionRecT0 = Date.now();
  function sessSanitize(v, maxLen) {
    let s = String(v === undefined || v === null ? '' : v);
    s = s.replace(/(?:\+|00)?972[\s()-]*0?[\d\s()-]{7,12}\d/g, '<phone>');
    s = s.replace(/(?<!\d)\(?0?5\d\)?[\s-]?\d{2,3}[\s-]?\d{2,4}[\s-]?\d{2,4}(?!\d)/g, '<phone>');
    s = s.replace(/\b0\d{1,2}[\s-]?\d{3}[\s-]?\d{4}\b/g, '<phone>');
    s = s.replace(/(?<!\d)\d(?:[\s-]?\d){6,8}(?!\d)/g, m => { const d = m.replace(/\D/g, ''); return '*'.repeat(d.length - 3) + d.slice(-3); });
    s = s.replace(/\d{4,}/g, m => '*'.repeat(m.length - 3) + m.slice(-3));
    s = s.replace(/\s+/g, ' ').trim();
    return s.slice(0, maxLen || 120);
  }
  function sessRec(type, detail) {
    try {
      // Toast texts may carry names after a colon: keep only the part before it.
      if (type === 'toast') detail = String(detail === undefined || detail === null ? '' : detail).split(':')[0];
      sessionRec.push({ t: Date.now() - sessionRecT0, k: sessSanitize(type, 24), d: sessSanitize(detail, 140) });
      while (sessionRec.length > SESSION_REC_MAX_EVENTS) sessionRec.shift();
    } catch (_) {}
  }
  function sessElDesc(el) {
    try {
      if (!el || !el.getAttribute) return '?';
      const id = el.id || (el.closest && el.closest('[id]') && el.closest('[id]').id) || '';
      const idx = el.getAttribute('data-ac-idx');
      const step = el.getAttribute('data-step');
      return sessSanitize((id || el.tagName || '?') + (idx !== null && idx !== undefined ? '#idx' + idx : '') + (step ? ' step' + step : ''), 60);
    } catch (_) { return '?'; }
  }
  function buildSessionReport(extra) {
    const lines = [];
    let head = {};
    try { head = Object.assign({ v: SCRIPT_VERSION, events: sessionRec.length }, extra || {}); } catch (_) {}
    lines.push('SmartBase session report ' + sessSanitize(JSON.stringify(head), 400));
    for (let i = 0; i < sessionRec.length; i++) {
      const e = sessionRec[i];
      lines.push(String(e.t) + 'ms ' + e.k + ' ' + e.d);
    }
    let out = lines.join('\n');
    if (out.length > SESSION_REC_MAX_CHARS) out = lines[0] + '\n...\n' + out.slice(out.length - SESSION_REC_MAX_CHARS);
    return out;
  }

  function sessPageElDesc(el) {
    try {
      if (!el || !el.tagName) return '?';
      const tag = String(el.tagName).toLowerCase();
      const g = n => (el.getAttribute ? (el.getAttribute(n) || '') : '');
      const type = g('type');
      const bits = [tag + (type ? '[' + type + ']' : '')];
      const id = el.id || g('name');
      if (id) bits.push('#' + id);
      const role = g('role');
      if (role) bits.push('role=' + role);
      const tid = g('data-testid');
      if (tid) bits.push('"' + tid + '"');
      return sessSanitize(bits.join(' '), 90);
    } catch (_) { return '?'; }
  }
  function sessInstallHooks(doc, win, shadowRoot) {
    try {
      const lastInput = new Map();
      // Quick-fill overlay (inside the shadow root): element ids only.
      if (shadowRoot && shadowRoot.addEventListener) {
        ['pointerdown', 'pointerup', 'click', 'focusin', 'focusout'].forEach(type => {
          shadowRoot.addEventListener(type, e => { sessRec('qf_' + type, sessElDesc(e && e.target)); }, true);
        });
      }
      // Regular SmartBase page (outside the overlay): element kind/name only, never values.
      if (doc && doc.addEventListener) {
        const outside = e => { try { return !(e && e.target && e.target.closest && e.target.closest('#sb-qf-host')); } catch (_) { return true; } };
        ['click', 'focusin', 'focusout'].forEach(type => {
          doc.addEventListener(type, e => { if (outside(e)) sessRec('pg_' + type, sessPageElDesc(e && e.target)); }, true);
        });
        ['input', 'change'].forEach(type => {
          doc.addEventListener(type, e => {
            if (!outside(e)) return;
            const el = e && e.target; const now = Date.now();
            if (lastInput.get(el) && now - lastInput.get(el) < 1500 && type === 'input') return;
            lastInput.set(el, now);
            let len = 0; try { len = String((el && el.value) || '').length; } catch (_) {}
            sessRec('pg_' + type, sessPageElDesc(el) + ' len=' + len);
          }, true);
        });
        // Visible page toasts / alerts: only a length and keyword flags, never the text (it may hold names).
        try {
          const MO = (win && win.MutationObserver) || (typeof MutationObserver !== 'undefined' ? MutationObserver : null);
          if (MO && doc.body) {
            new MO(muts => {
              muts.forEach(m => (m.addedNodes || []).forEach(n => {
                try {
                  if (!n || n.nodeType !== 1 || (n.closest && n.closest('#sb-qf-host'))) return;
                  const role = (n.getAttribute && n.getAttribute('role')) || '';
                  const cls = String(n.className || '');
                  if (!/alert|status/i.test(role) && !/toast|snack|notif|alert/i.test(cls)) return;
                  const txt = String(n.textContent || '').trim();
                  if (!txt) return;
                  const flags = [/שגיאה|נכשל|לא ניתן|error|fail/i.test(txt) ? 'error' : '', /נשמר|הצלח|success|saved/i.test(txt) ? 'ok' : ''].filter(Boolean).join(',');
                  sessRec('pg_toast', 'len=' + txt.length + (flags ? ' ' + flags : ''));
                } catch (_) {}
              }));
            }).observe(doc.body, { childList: true, subtree: true });
          }
        } catch (_) {}
      }
      if (win && win.addEventListener) {
        const loc = () => { try { return sessSanitize(String(win.location.pathname || '') + String(win.location.hash || ''), 100); } catch (_) { return ''; } };
        ['hashchange', 'popstate'].forEach(t => win.addEventListener(t, () => sessRec('pg_' + t, loc())));
        win.addEventListener('error', e => { sessRec('js_error', (e && e.message) || 'error'); });
        win.addEventListener('unhandledrejection', () => { sessRec('js_rejection', ''); });
        const vv = win.visualViewport;
        if (vv && typeof vv.addEventListener === 'function') vv.addEventListener('resize', () => { sessRec('viewport', Math.round(vv.height)); });
        sessRec('start', 'page=' + loc());
      }
    } catch (_) {}
  }
  // SESSION-RECORDER-END

  // Hide legacy built-in demo FAB if running on smartbase.html / simulator.html
  function hideLegacyDemoFab() {
    const demoFab = document.getElementById('ext-fab');
    if (demoFab && document.getElementById('ext-drawer')) {
      demoFab.style.display = 'none';
    }
  }
  hideLegacyDemoFab();

  // Allow hot-upgrading if an older version was already mounted
  const existingHost = document.getElementById('sb-qf-host');
  if (window.__SMARTBASE_QUICKFILL_VERSION__ === SCRIPT_VERSION && existingHost) return;
  if (existingHost) existingHost.remove();
  window.__SMARTBASE_QUICKFILL_LOADED__ = true;
  window.__SMARTBASE_QUICKFILL_VERSION__ = SCRIPT_VERSION;

  const STORAGE_KEY = 'sb_quickfill_v2';
  const SANDBOX_SESSION_KEY = 'sb_qf_sandbox_session';
  const SIGN_WATCH_KEY = 'sb_qf_sign_watch';
  const BROWSER_TRIP_KEY = 'sb_qf_browser_trip';
  const QUICK_CLOSE_LOG_KEY = 'sb_qf_quick_close_log';
  const PEOPLE_SAVE_LOG_KEY = 'sb_qf_people_save_log';
  const DIAG_LOG_MAX_ENTRIES = 150;
  const MAX_RECENTS = 3;

  const TRIP_PURPOSES = [
    'תפקיד', 'נסיעה פרטית', 'אחזקה', 'חניית לילה', 'נסיעת מבחן לרכב',
    'מבחן שליטה', 'טיפול שבועי', 'טיפול חודשי', 'טיפול תלת', 'רענון נהג מילואים',
    'הכשרה כביש יום', 'הכשרה כביש לילה', 'הכשרה שטח יום', 'הכשרה שטח לילה', 'הכרת הרכב עיוני ומעשי',
    'הכרת גזרה', 'טיפול דו-שבועי', 'תרגולת 3.07', 'רענון נהג מילואים בשטח', 'הכשרת נגרר',
    'לינת בית', 'רענון מעשי למלגזה', 'לימוד נהיגה', 'ציר קיצון', 'רענון נהג',
    'הובלת חומ"ס', 'רענון חומ"ס', 'הדרכת נהיגה', 'מפגש כביש מסלול', 'נהיגה חשוכה',
    'רענון נהיגה חשוכה', 'גרירת מטוס', 'נהיגה עצמית', 'ביצוע היתר 52', 'תוכן רפואי היתר 52',
    'נסיעה למוסך ללא מסמכי רכב', 'הכשרת צמ"ה', 'הכשרת רכב חשמלי', 'הכשרת מלגזה', 'היתר גרור 58'
  ];

  const FIELD_DEFS = [
    { key: 'origin', label: 'מוצא (שלב 1)', card: 'לאן נוסעים', hints: ['מוצא', 'בסיס מוצא', 'origin'] },
    { key: 'addStopBtn', label: 'כפתור הוספת עצירה', card: 'לאן נוסעים', hints: ['הוספת עצירה', 'הוסף עצירה'], isButton: true },
    { key: 'stop', label: 'תחנת עצירה (שלב 1)', card: 'לאן נוסעים', hints: ['עצירה', 'תחנת עצירה', 'ביניים', 'stop'] },
    { key: 'dest', label: 'יעד (שלב 1)', card: 'לאן נוסעים', hints: ['יעד', 'יעד נסיעה', 'dest'] },
    { key: 'purpose', label: 'מטרת הנסיעה (שלב 1)', card: 'מהי מטרת הנסיעה', hints: ['מהי מטרת הנסיעה', 'מטרת הנסיעה', 'תפקיד', 'purpose'] },
    { key: 'nextStep1Btn', label: 'כפתור המשך (שלב 1 ← 2)', hints: ['המשך', 'המשך לשיבוץ'], isButton: true },
    { key: 'plate', label: 'מספר הרכב (שלב 2)', card: 'מספר הרכב', hints: ["מס' לוחית רישוי/צ'", 'לוחית רישוי', 'מספר הרכב', 'plate'] },
    { key: 'driverId', label: 'ת"ז נהג (שלב 2)', card: 'בחירת נהג', hints: ['תעודת זהות', 'נהג', 'driver'] },
    { key: 'cmdId', label: 'ת"ז מפקד משימה (שלב 2)', card: 'בחירת מפקד משימה', hints: ['תעודת זהות', 'מפקד משימה', 'cmd'] },
    { key: 'dispId', label: 'ת"ז מפקד משלח (שלב 2)', card: 'בחירת מפקד משלח', hints: ['תעודת זהות', 'משלח', 'disp'] },
    { key: 'nextStep2Btn', label: 'כפתור המשך (שלב 2 ← 3)', hints: ['המשך', 'המשך לאישור'], isButton: true },
    { key: 'ackCheckbox', label: 'קראתי והבנתי (שלב 3)', hints: ['קראתי והבנתי את ההנחיות', 'קראתי והבנתי', 'הנחיות'] },
    { key: 'odometer', label: 'קילומטראז\' (שלב 3)', card: 'קילומטראז', hints: ['ק"מ', 'קילומטראז', 'קילומטר', 'odometer'] }
  ];

  const BUILTIN_PLACES = [
    // צפון ויישובי הגליל/גולן/עמקים
    'בית הלל', 'בית הילל', 'מרחב צפון', 'פיקוד צפון', 'כרמיאל', 'כרכור', 'פרדס חנה כרכור',
    'כרמי יוסף', 'כרם שלום', 'קריית שמונה', 'חצור הגלילית', 'חצור', 'צפת', 'ראש פינה', 'מטולה',
    'טבריה', 'נהריה', 'עכו', 'שלומי', 'מעלות תרשיחא', 'קצרין', 'עפולה', 'נצרת', 'נוף הגליל',
    'מגדל העמק', 'יוקנעם', 'יקנעם עילית', 'חיפה', 'קריות', 'קריית אתא', 'קריית ביאליק',
    'קריית מוצקין', 'קריית ים', 'טירת כרמל', 'זכרון יעקב', 'בנימינה', 'חדרה', 'קיסריה', 'אור עקיבא',
    'עין זיתים', 'עמיעד', 'מחנה עמיעד', 'מחנה פילון', 'מחנה ירדן', 'מחנה נפח', 'מחנה גיבור',
    'מחנה שרגא', 'מחנה בירנית', 'מחנה דוד', 'מחנה עמוס', 'מחנה חורון', 'רמת הגולן', 'אליעד',
    'צומת גולני', 'צומת מחניים', 'צומת עמיעד', 'צומת הכוח', 'כפר גלעדי', 'דפנה', 'דן', 'שאר ישוב',
    // מרכז והשרון
    'תל אביב', 'יפו', 'רמת גן', 'גבעתיים', 'בני ברק', 'פתח תקווה', 'ראשון לציון', 'חולון', 'בת ים',
    'הרצליה', 'רעננה', 'כפר סבא', 'הוד השרון', 'רמת השרון', 'נתניה', 'כפר יונה', 'אבן יהודה',
    'ראש העין', 'אלעד', 'שדרות', 'יהוד', 'אור יהודה', 'קריית אונו', 'לוד', 'רמלה', 'מודיעין',
    'שוהם', 'רחובות', 'נס ציונה', 'יבנה', 'גדרה', 'אשדוד', 'אשקלון', 'קריית גת', 'קריית מלאכי',
    'תל השומר', 'צריפין', 'מחנה צריפין', 'גלילות', 'מחנה גלילות', 'קריה', 'מחנה רבין',
    'פלמחים', 'תל נוף', 'חצור בסיס', 'מחנה סירקין', 'בית דגן', 'בה"ד 10', 'בה"ד 11', 'בה"ד 20',
    'מחנה נחשונים', 'נחשונים', 'מחנה עופר', 'עטרות', 'אריאל', 'בית אל', 'מעלה אדומים',
    // ירושלים והשפלה
    'ירושלים', 'בית שמש', 'מבשרת ציון', 'מודיעין עילית', 'לכיש', 'בית גוברין', 'חברון', 'קריית ארבע',
    // דרום ונגב
    'באר שבע', 'עומר', 'להבים', 'מיתר', 'דימונה', 'ערד', 'ירוחם', 'מצפה רמון', 'אופקים', 'נתיבות',
    'שדרות', 'זיקים', 'יד מרדכי', 'רעים', 'בארי', 'נחל עוז', 'כפר עזה', 'אורים', 'גדוד הבשור',
    'אוגדת עזה', 'מחנה רעים', 'עיר הבה"דים', 'קריית ההדרכה', 'צאלים', 'שיזפון', 'בה"ד 1', 'רמון',
    'עובדה', 'נבטים', 'חצרים', 'שדה בוקר', 'יטבתה', 'אילת', 'קציעות', 'ניצנה', 'ניר עם', 'נירים',
    'משמר הנגב', 'גבולות', 'שבטה', 'מחנה נתן', 'מחנה יפתח', 'מחנה תמנע', 'עין יהב', 'סדום'
  ];

  // ---------------------------------------------------------------------------
  // 1. Local Storage & Clipboard
  // ---------------------------------------------------------------------------
  function getDefaultData() {
    return {
      myId: '',
      theme: 'dark',
      purposeCounts: { 'תפקיד': 1 },
      recentPurposes: [{ value: 'תפקיד', ts: Date.now() }],
      recentVehicles: [],
      recentPlaces: [],
      recentPeople: [],
      cachedStations: [],
      lastOdometers: {},
      pendingNameLookup: {},
      customSelectors: {},
      routes: [
        {
          name: 'בית הלל ◄ מרחב צפון ◄ בית הלל',
          origin: 'בית הלל',
          stop: 'מרחב צפון',
          dest: 'בית הלל',
          purpose: 'תפקיד',
          tripType: 'נסיעה מנהלתית'
        }
      ],
      vehicles: [],
      people: []
    };
  }

  function storageGet(key) {
    try {
      if (window.AndroidStorage && typeof window.AndroidStorage.get === 'function') {
        const v = window.AndroidStorage.get(key);
        if (v) return v;
      }
    } catch (_) {}
    try {
      if (typeof GM_getValue === 'function') {
        const v = GM_getValue(key, null);
        if (v !== null && v !== undefined) return v;
      }
    } catch (_) {}
    try {
      return localStorage.getItem(key);
    } catch (_) {
      return null;
    }
  }

  function storageSet(key, value) {
    try {
      if (window.AndroidStorage && typeof window.AndroidStorage.set === 'function') {
        window.AndroidStorage.set(key, value);
      }
    } catch (_) {}
    try {
      if (typeof GM_setValue === 'function') {
        GM_setValue(key, value);
      }
    } catch (_) {}
    try {
      localStorage.setItem(key, value);
    } catch (_) {}
  }

  async function copyToClipboard(text, promptTitle) {
    try {
      if (window.AndroidStorage && typeof window.AndroidStorage.copyText === 'function') {
        window.AndroidStorage.copyText(text);
        return true;
      }
    } catch (_) {}
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (_) {}
    window.prompt(promptTitle || 'העתק:', text);
    return false;
  }

  function loadData() {
    try {
      const raw = storageGet(STORAGE_KEY);
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      const def = getDefaultData();
      if (!parsed || typeof parsed !== 'object') return def;
      const legacyCounts = parsed.purposeCounts && typeof parsed.purposeCounts === 'object' ? parsed.purposeCounts : def.purposeCounts;
      const rawRecentPurposes = Array.isArray(parsed.recentPurposes)
        ? parsed.recentPurposes
            .filter(x => x && TRIP_PURPOSES.includes(x.value))
            .slice()
            .sort((a, b) => Number(b.ts || 0) - Number(a.ts || 0))
        : Object.keys(legacyCounts)
            .filter(p => TRIP_PURPOSES.includes(p))
            .sort((a, b) => Number(legacyCounts[b] || 0) - Number(legacyCounts[a] || 0))
            .map((value, i) => ({ value, ts: Date.now() - i * 1000 }));
      const migratedPurposes = [];
      const seenPurp = new Set();
      for (const rp of rawRecentPurposes) {
        if (!rp || !rp.value || seenPurp.has(rp.value)) continue;
        seenPurp.add(rp.value);
        migratedPurposes.push({ value: rp.value, ts: Number(rp.ts || 0) });
      }
      const rawRecentVehicles = Array.isArray(parsed.recentVehicles) ? parsed.recentVehicles : [];
      const vehicles = Array.isArray(parsed.vehicles) ? parsed.vehicles.slice() : [];
      for (const rv of rawRecentVehicles) {
        const p = String(rv && rv.plate || '').trim();
        if (p.length >= 4 && !vehicles.some(v => String(v.plate || '').trim() === p)) {
          vehicles.push({ name: String(rv.name || '').trim() || 'רכב', plate: p });
        }
      }
      const recentVehicles = [];
      const seenVeh = new Set();
      const sortedRawRecVeh = rawRecentVehicles
        .filter(rv => rv && String(rv.plate || '').trim())
        .slice()
        .sort((a, b) => Number(b.ts || 0) - Number(a.ts || 0));
      for (const rv of sortedRawRecVeh) {
        const p = String(rv.plate || '').trim();
        if (seenVeh.has(p)) continue;
        seenVeh.add(p);
        recentVehicles.push({ plate: p, name: String(rv.name || '').trim(), ts: Number(rv.ts || 0) });
      }
      return {
        myId: typeof parsed.myId === 'string' ? parsed.myId.replace(/\D/g, '').slice(0, 9) : '',
        theme: parsed.theme === 'light' ? 'light' : 'dark',
        purposeCounts: legacyCounts,
        recentPurposes: migratedPurposes.length ? migratedPurposes : def.recentPurposes,
        recentVehicles,
        recentPlaces: Array.isArray(parsed.recentPlaces) ? parsed.recentPlaces : [],
        recentPeople: Array.isArray(parsed.recentPeople) ? parsed.recentPeople : [],
        cachedStations: Array.isArray(parsed.cachedStations) ? parsed.cachedStations : [],
        lastOdometers: parsed.lastOdometers && typeof parsed.lastOdometers === 'object' ? parsed.lastOdometers : {},
        pendingNameLookup: parsed.pendingNameLookup && typeof parsed.pendingNameLookup === 'object' ? parsed.pendingNameLookup : {},
        customSelectors: parsed.customSelectors && typeof parsed.customSelectors === 'object' ? parsed.customSelectors : {},
        routes: Array.isArray(parsed.routes) ? parsed.routes : def.routes,
        vehicles,
        people: Array.isArray(parsed.people) ? parsed.people : [],
        signature: Array.isArray(parsed.signature) ? parsed.signature : [],
        autoSaveSign: parsed.autoSaveSign !== false,
        autoOpenTicketAfterSave: parsed.autoOpenTicketAfterSave !== false
      };
    } catch (_) {
      return getDefaultData();
    }
  }

  let appData = loadData();

  function saveData() {
    try {
      storageSet(STORAGE_KEY, JSON.stringify(appData));
    } catch (_) {
      showToast('לא ניתן לשמור לאחסון המקומי');
    }
  }

  // ---------------------------------------------------------------------------
  // 1B. Safe Sandbox Mode (Session-only) & Passive Phone Network Observer
  // ---------------------------------------------------------------------------
  function isSandboxMode() {
    try {
      return sessionStorage.getItem(SANDBOX_SESSION_KEY) === '1';
    } catch (_) {
      return false;
    }
  }

  function setSandboxMode(enabled) {
    try {
      if (enabled) sessionStorage.setItem(SANDBOX_SESSION_KEY, '1');
      else sessionStorage.removeItem(SANDBOX_SESSION_KEY);
    } catch (_) {}
    if (typeof syncSandboxBanner === 'function') syncSandboxBanner();
  }

  function normalizeIlPhone(raw) {
    const digits = String(raw || '').replace(/\D/g, '');
    if (!digits) return '';
    if (digits.startsWith('972') && digits.length >= 11 && digits.length <= 12) {
      return '0' + digits.slice(3);
    }
    if (digits.startsWith('05') && digits.length === 10) return digits;
    if (digits.startsWith('5') && digits.length === 9) return '0' + digits;
    return '';
  }

  function cachePhonesFromJson(node, depth) {
    if (!node || typeof node !== 'object' || depth > 6) return;
    if (!window.__SB_QF_PHONE_CACHE__) window.__SB_QF_PHONE_CACHE__ = {};
    if (Array.isArray(node)) {
      for (let i = 0; i < Math.min(node.length, 40); i++) {
        cachePhonesFromJson(node[i], depth + 1);
      }
      return;
    }
    const rawPhone = node.phone || node.phoneNumber || node.mobile || node.cellPhone || node.telephone || node.factorMobilePhone || '';
    const normPhone = normalizeIlPhone(rawPhone);
    if (normPhone) {
      const fullName = `${node.firstName || node.factorFirstName || ''} ${node.lastName || node.factorLastName || ''}`.trim() || node.fullName || node.name || node.displayName || '';
      if (fullName) window.__SB_QF_PHONE_CACHE__[fullName.replace(/\s+/g, ' ').trim()] = normPhone;
      if (node.id || node.tz || node.factorId) window.__SB_QF_PHONE_CACHE__[String(node.id || node.tz || node.factorId).trim()] = normPhone;
    }
    const keys = Object.keys(node);
    for (let i = 0; i < Math.min(keys.length, 30); i++) {
      const v = node[keys[i]];
      if (v && typeof v === 'object') cachePhonesFromJson(v, depth + 1);
    }
  }

  function sanitizeForSchema(val, keyName, depth) {
    if (depth > 6) return '<MAX_DEPTH>';
    if (val === null || val === undefined) return val;
    const k = String(keyName || '');

    if (/signature|image|base64/i.test(k)) return '<REDACTED_SIG>';
    if (/phone|mobile|cell|telephone/i.test(k)) return '<REDACTED_PHONE>';
    if (/firstName|lastName|fullName|displayName|driverName|email/i.test(k)) return '<REDACTED_NAME>';
    if (/^(tz|idNumber|nationalId)$/i.test(k) || /nationalid|tz/i.test(k)) return '<REDACTED_ID>';
    if (/token|jwt|secret|address|hash|oid|tid|personalNumber|cookie|authorization/i.test(k)) return '<REDACTED>';

    if (typeof val === 'string') {
      let s = val
        .replace(/(?:\+?972|0)5\d[\s-]?\d{3}[\s-]?\d{4}/g, '<PHONE>')
        .replace(/\b\d{9}\b/g, '<ID>');
      if (s.length > 120) s = s.slice(0, 120) + '...';
      return s;
    }
    if (typeof val === 'number') {
      if (Number.isInteger(val) && val >= 100000000 && val <= 999999999) return '<ID>';
      return val;
    }
    if (typeof val === 'boolean') return val;
    if (Array.isArray(val)) {
      return val.slice(0, 2).map(item => sanitizeForSchema(item, keyName, depth + 1));
    }
    if (typeof val === 'object') {
      const out = {};
      const keys = Object.keys(val).slice(0, 35);
      for (const prop of keys) {
        out[prop] = sanitizeForSchema(val[prop], prop, depth + 1);
      }
      return out;
    }
    return String(val);
  }

  function sanitizeUrlForLog(rawUrl) {
    try {
      const u = new URL(String(rawUrl || ''), location.origin);
      const paramNames = Array.from(u.searchParams.keys());
      return u.pathname + (paramNames.length ? `?params=${paramNames.join(',')}` : '');
    } catch (_) {
      return String(rawUrl || '').split('?')[0].slice(0, 140);
    }
  }

  function isTelemetryUrl(url) {
    return /\/rb_[a-f0-9-]+|dynatrace|telemetry|\/g\/collect\b|google-analytics|googletagmanager/i.test(String(url || ''));
  }

  function recordApiSchema(method, url, status, payloadObj, blocked) {
    try {
      const rawUrl = String(url || '');
      if (/\/auth\//i.test(rawUrl) || isTelemetryUrl(rawUrl)) return;
      if (!window.__SB_QF_API_LOG__) window.__SB_QF_API_LOG__ = [];
      const entry = {
        time: new Date().toISOString(),
        method: String(method || 'GET').toUpperCase(),
        path: sanitizeUrlForLog(rawUrl),
        status: Number(status || 0),
        blocked: Boolean(blocked),
        schema: payloadObj !== undefined ? sanitizeForSchema(payloadObj, '', 0) : null
      };
      const idx = window.__SB_QF_API_LOG__.findIndex(
        x => x.method === entry.method && x.path === entry.path && x.blocked === entry.blocked
      );
      if (idx !== -1) window.__SB_QF_API_LOG__.splice(idx, 1);
      window.__SB_QF_API_LOG__.unshift(entry);

      if (window.__SB_QF_API_LOG__.length > 30) {
        const isPriority = x => x.blocked || /\/workcard\//i.test(x.path);
        const priority = window.__SB_QF_API_LOG__.filter(isPriority);
        const others = window.__SB_QF_API_LOG__.filter(x => !isPriority(x));
        window.__SB_QF_API_LOG__ = priority.concat(others).slice(0, 30);
      }
    } catch (_) {}
  }

  function parseBodyForSchema(body) {
    if (typeof body !== 'string' || !body.trim()) return body ? '<NON_TEXT_BODY>' : null;
    try {
      return JSON.parse(body);
    } catch (_) {
      return body.slice(0, 120);
    }
  }

  function shouldBlockWrite(method, url) {
    if (!isSandboxMode()) return false;
    const m = String(method || 'GET').toUpperCase();
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(m)) return false;
    const u = String(url || '');
    // Default-Deny: allow ONLY explicit auth/login/token or read-only lookup endpoints
    if (
      /\/(login|auth|token|oauth|sso|logout|refresh|openid)\b|microsoftonline|b2clogin|\b(check|validate|search|lookup|available|availability)\b|get-by-|getBy|ituran-grade/i.test(u) ||
      /\/workcard\/api\/mission-target\/?(\?|$)/i.test(u) ||
      /\/workcard\/api\/mission\/getMissionsByUser\b/i.test(u)
    ) {
      return false;
    }
    return true;
  }

  function logBlockedWrite(method, url, body) {
    if (!window.__SB_QF_BLOCKED_LOG__) window.__SB_QF_BLOCKED_LOG__ = [];
    const parsedBody = parseBodyForSchema(body);
    const sanitizedBody = parsedBody !== null ? sanitizeForSchema(parsedBody, '', 0) : null;
    window.__SB_QF_BLOCKED_LOG__.unshift({
      time: new Date().toISOString(),
      method: String(method || 'POST').toUpperCase(),
      path: sanitizeUrlForLog(url),
      body: sanitizedBody
    });
    window.__SB_QF_BLOCKED_LOG__ = window.__SB_QF_BLOCKED_LOG__.slice(0, 20);
    recordApiSchema(method, url, 200, parsedBody, true);
    if (typeof syncSandboxBanner === 'function') syncSandboxBanner();
    if (typeof showToast === 'function') {
      showToast('🛡️ מצב בדיקה: שליחה לשרת נחסמה — לא נשלחה הודעה לקצין הרכב!');
    }
  }

  function installNetworkHooks() {
    if (window.__SB_QF_NET_HOOKED__) return;
    window.__SB_QF_NET_HOOKED__ = true;
    window.__SB_QF_PHONE_CACHE__ = window.__SB_QF_PHONE_CACHE__ || {};
    window.__SB_QF_BLOCKED_LOG__ = window.__SB_QF_BLOCKED_LOG__ || [];
    window.__SB_QF_API_LOG__ = window.__SB_QF_API_LOG__ || [];

    const captureMissionsReq = (rawUrl, authHdr, reqBody) => {
      try {
        const uStr = String(rawUrl || '');
        if (authHdr && /\/workcard\/api\//i.test(uStr)) {
          window.__SB_QF_LAST_AUTH_HEADER__ = String(authHdr);
        }
        if (!/\/workcard\/api\/mission\/getMissionsByUser\b/i.test(uStr)) return;
        const absUrl = new URL(uStr, location.origin).href;
        window.__SB_QF_MISSIONS_REQ__ = {
          url: absUrl,
          authHeader: authHdr ? String(authHdr) : (window.__SB_QF_LAST_AUTH_HEADER__ || ''),
          body: typeof reqBody === 'string' && reqBody.trim() ? reqBody : '{}'
        };
      } catch (_) {}
    };

    const cacheMissionsList = (rawUrl, data) => {
      try {
        if (!/\/workcard\/api\/mission\/getMissionsByUser\b/i.test(String(rawUrl || ''))) return;
        const arr = Array.isArray(data)
          ? data
          : (data && Array.isArray(data.data) ? data.data : (data && Array.isArray(data.missions) ? data.missions : null));
        if (!arr) return;
        const list = [];
        for (let i = 0; i < arr.length && list.length < 50; i++) {
          const m = arr[i];
          if (!m || typeof m !== 'object') continue;
          const idRaw = m.id !== undefined ? m.id : m.missionId;
          const idStr = String(idRaw || '').replace(/\D/g, '');
          const idNum = idStr ? Number(idStr) : 0;
          if (!idStr || !idNum) continue;
          const statusId = Number(m.missionStatusId !== undefined ? m.missionStatusId : (m.mission_status_id !== undefined ? m.mission_status_id : 0)) || 0;
          const endTime = m.endTime ? String(m.endTime).trim() : '';
          const isCanceled = Boolean(m.isCanceled || m.isCancelled);
          const isClosed = statusId === 4 || Boolean(endTime) || isCanceled;
          const plate = String(m.plateNumber || '').trim();
          const startOdo = Number(m.currKilometrage || 0) || 0;
          const stations = Array.isArray(m.stations) ? m.stations : [];
          const route = stations.map(s => String((s && s.description) || '').trim()).filter(Boolean).join(' ◄ ');
          const officials = Array.isArray(m.officials) ? m.officials : [];
          const totalCount = officials.length;
          let signedCount = 0;
          for (let o = 0; o < officials.length; o++) {
            if (officials[o] && officials[o].isSigned) signedCount++;
          }
          const isAllSigned = !isClosed && ((totalCount > 0 && signedCount === totalCount) || statusId === 2);
          const rawDate = m.createdAt || m.createDate || m.createdDate || m.creationDate || m.startTime || m.updatedAt || '';
          const parsedMs = rawDate ? (Date.parse(String(rawDate)) || 0) : 0;
          list.push({ id: idStr, idNum, statusId, endTime, isClosed, isAllSigned, plate, startOdo, route, signedCount, totalCount, createdMs: parsedMs });
        }
        window.__SB_QF_LAST_MISSIONS__ = list;
        window.__SB_QF_LAST_MISSIONS_AT__ = Date.now();
      } catch (_) {}
    };
    window.__SB_QF_CACHE_MISSIONS_LIST__ = cacheMissionsList;

    // Names the app already receives in SmartBase's own "my missions" response (no extra calls): id -> full name.
    const harvestMissionNames = (rawUrl, data) => {
      try {
        if (!/\/workcard\/api\/mission\/getMissionsByUser\b/i.test(String(rawUrl || ''))) return;
        const map = window.__SB_QF_MISSION_NAMES__ = window.__SB_QF_MISSION_NAMES__ || {};
        const roleMap = window.__SB_QF_MISSION_ROLES__ = window.__SB_QF_MISSION_ROLES__ || {};
        const firstNonEmpty = (...vals) => {
          for (let i = 0; i < vals.length; i++) {
            const v = vals[i];
            if (v !== undefined && v !== null && String(v).trim() !== '') return v;
          }
          return undefined;
        };
        const walk = (o, depth, inOfficialCtx) => {
          if (!o || typeof o !== 'object' || depth > 8) return;
          if (Array.isArray(o)) { for (let i = 0; i < o.length && i < 500; i++) walk(o[i], depth + 1, inOfficialCtx); return; }
          const hasExplicitPersonId =
            firstNonEmpty(o.factorId, o.tz, o.idNumber, o.nationalId) !== undefined;
          const isOfficialObj = Boolean(
            inOfficialCtx ||
            hasExplicitPersonId ||
            firstNonEmpty(o.factorTypeId, o.factorFirstName, o.factorLastName, o.firstName, o.lastName) !== undefined ||
            (o.isSigned !== undefined && o.isSigned !== null)
          );
          if (isOfficialObj) {
            const rawId = [o.factorId, o.tz, o.idNumber, o.nationalId, o.id]
              .find(v => v !== undefined && v !== null && String(v).trim() !== '' && String(v).replace(/\D/g, '').length >= 7);
            const fn = String(firstNonEmpty(o.factorFirstName, o.firstName) || '').trim();
            const ln = String(firstNonEmpty(o.factorLastName, o.lastName) || '').trim();
            const rawFull = (fn || ln)
              ? `${fn} ${ln}`
              : String(firstNonEmpty(o.factorFullName, o.factorName, o.fullName, o.displayName, o.name) || '');
            const full = rawFull.replace(/\s+/g, ' ').trim();
            if (rawId !== undefined && full) {
              let id = String(rawId).replace(/\D/g, '');
              if (id.length === 7 || id.length === 8) id = id.padStart(9, '0');
              const nameOk = typeof isValidResolvedPersonName === 'function'
                ? isValidResolvedPersonName(full)
                : (full.length >= 2 && /[\u0590-\u05FF]/.test(full));
              if (id.length === 9 && nameOk) {
                const cleanFull = typeof sanitizeResolvedPersonName === 'function' ? sanitizeResolvedPersonName(full) : full;
                // newest-first response: keep an existing multi-word name, do not downgrade it to a single word
                if (cleanFull && (!map[id] || (map[id].indexOf(' ') === -1 && cleanFull.indexOf(' ') !== -1))) {
                  map[id] = cleanFull;
                }
                if (typeof normalizeTeamRole === 'function') {
                  const r = normalizeTeamRole(firstNonEmpty(o.factorTypeId, o.role));
                  if (r && !roleMap[id]) roleMap[id] = r;
                }
              }
            }
          }
          for (const k of Object.keys(o)) {
            const v = o[k];
            if (v && typeof v === 'object') {
              const childOfficialCtx = inOfficialCtx || /^(officials|driver|missionCommander|expeditionCommander|dispatcher|factors|crew)$/i.test(k);
              walk(v, depth + 1, childOfficialCtx);
            }
          }
        };
        walk(data, 0, false);
      } catch (_) {}
    };
    window.__SB_QF_HARVEST_MISSION_NAMES__ = harvestMissionNames;

    const captureCreatedTicketId = (rawUrl, data) => {
      try {
        const uStr = String(rawUrl || '');
        if (!/\/workcard\/api\/mission/i.test(uStr) || /getMissionsByUser/i.test(uStr)) return;
        const tid = data && (data.id || data.missionId || (data.data && (data.data.id || data.data.missionId)));
        if (tid && /^\d{4,12}$/.test(String(tid))) {
          window.__SB_QF_LAST_CREATED_TICKET_ID__ = String(tid);
        }
      } catch (_) {}
    };

    const origFetch = window.fetch;
    if (typeof origFetch === 'function') {
      window.fetch = function (input, init) {
        const url = typeof input === 'string' ? input : (input && input.url) || '';
        const method = (init && init.method) || (input && input.method) || 'GET';
        const body = init && init.body !== undefined ? init.body : '';
        if (shouldBlockWrite(method, url)) {
          if (!isTelemetryUrl(url)) {
            logBlockedWrite(method, url, body);
          }
          const mockPayload = JSON.stringify({ ok: true, id: 9990001, missionId: 9990001, status: 'PENDING', mock: true });
          return Promise.resolve(new Response(mockPayload, { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }
        try {
          let authHdr = '';
          const h = (init && init.headers) || (input && input.headers);
          if (h) {
            if (typeof h.get === 'function') authHdr = h.get('Authorization') || h.get('authorization') || '';
            else if (typeof h === 'object') authHdr = h.Authorization || h.authorization || '';
          }
          captureMissionsReq(url, authHdr, body);
        } catch (_) {}
        return origFetch.apply(this, arguments).then(res => {
          try {
            const upperMethod = String(method || 'GET').toUpperCase();
            if ((upperMethod === 'GET' || upperMethod === 'POST') && res && typeof res.clone === 'function') {
              const ct = res.headers && res.headers.get('content-type');
              if (ct && ct.includes('application/json')) {
                res.clone().json().then(data => {
                  cachePhonesFromJson(data, 0);
                  cacheStationsFromApi(url, data);
                  recordApiSchema(upperMethod, url, res.status, data, false);
                  harvestMissionNames(url, data);
                  cacheMissionsList(url, data);
                  if (upperMethod === 'POST') captureCreatedTicketId(url, data);
                }).catch(() => {});
              }
            }
          } catch (_) {}
          return res;
        });
      };
    }

    const origOpen = XMLHttpRequest.prototype.open;
    const origSetHeader = XMLHttpRequest.prototype.setRequestHeader;
    const origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url) {
      this.__sbMethod = method || 'GET';
      this.__sbUrl = url || '';
      this.__sbHeaders = {};
      return origOpen.apply(this, arguments);
    };
    XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
      try {
        if (!this.__sbHeaders) this.__sbHeaders = {};
        this.__sbHeaders[String(name || '').toLowerCase()] = String(value || '');
      } catch (_) {}
      return origSetHeader.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function (body) {
      if (shouldBlockWrite(this.__sbMethod, this.__sbUrl)) {
        if (!isTelemetryUrl(this.__sbUrl)) {
          logBlockedWrite(this.__sbMethod, this.__sbUrl, body);
        }
        const xhr = this;
        const mockObj = { ok: true, id: 9990001, missionId: 9990001, status: 'PENDING', mock: true };
        const mockPayload = JSON.stringify(mockObj);
        xhr.getAllResponseHeaders = () => 'content-type: application/json\r\n';
        xhr.getResponseHeader = (name) => (/^content-type$/i.test(String(name || '')) ? 'application/json' : null);
        setTimeout(() => {
          try {
            Object.defineProperty(xhr, 'readyState', { configurable: true, get: () => 4 });
            Object.defineProperty(xhr, 'status', { configurable: true, get: () => 200 });
            Object.defineProperty(xhr, 'statusText', { configurable: true, get: () => 'OK' });
            Object.defineProperty(xhr, 'responseURL', { configurable: true, get: () => String(xhr.__sbUrl || '') });
            Object.defineProperty(xhr, 'responseText', { configurable: true, get: () => mockPayload });
            Object.defineProperty(xhr, 'response', { configurable: true, get: () => (xhr.responseType === 'json' ? mockObj : mockPayload) });
            xhr.dispatchEvent(new Event('readystatechange'));
            xhr.dispatchEvent(new ProgressEvent('load'));
            xhr.dispatchEvent(new ProgressEvent('loadend'));
          } catch (_) {}
        }, 40);
        return;
      }
      try {
        const authHdr = this.__sbHeaders && this.__sbHeaders['authorization'] ? this.__sbHeaders['authorization'] : '';
        captureMissionsReq(this.__sbUrl, authHdr, body);
      } catch (_) {}
      this.addEventListener('load', function () {
        try {
          const upperMethod = String(this.__sbMethod || 'GET').toUpperCase();
          if (upperMethod !== 'GET' && upperMethod !== 'POST') return;
          let parsed = null;
          if (this.responseType === 'json' && this.response && typeof this.response === 'object') {
            parsed = this.response;
          } else if (typeof this.responseText === 'string' && (this.responseText.startsWith('{') || this.responseText.startsWith('['))) {
            parsed = JSON.parse(this.responseText);
          }
          if (parsed !== null) {
            cachePhonesFromJson(parsed, 0);
            cacheStationsFromApi(this.__sbUrl, parsed);
            recordApiSchema(upperMethod, this.__sbUrl, this.status, parsed, false);
            harvestMissionNames(this.__sbUrl, parsed);
            cacheMissionsList(this.__sbUrl, parsed);
            if (upperMethod === 'POST') captureCreatedTicketId(this.__sbUrl, parsed);
          }
        } catch (_) {}
      });
      return origSend.apply(this, arguments);
    };

    try {
      if (navigator && typeof navigator.sendBeacon === 'function') {
        const origBeacon = navigator.sendBeacon.bind(navigator);
        navigator.sendBeacon = function (url, data) {
          if (isSandboxMode()) {
            if (!isTelemetryUrl(url)) {
              logBlockedWrite('BEACON', url, data);
            }
            return true;
          }
          return origBeacon(url, data);
        };
      }
    } catch (_) {}
  }
  installNetworkHooks();

  // ---------------------------------------------------------------------------
  // 2. Helpers & State
  // ---------------------------------------------------------------------------
  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getRecentPurposes() {
    const raw = Array.isArray(appData.recentPurposes) ? appData.recentPurposes : [];
    const sorted = raw
      .filter(item => item && item.value && TRIP_PURPOSES.includes(item.value))
      .slice()
      .sort((a, b) => Number(b.ts || 0) - Number(a.ts || 0));
    const seen = new Set();
    const out = [];
    for (const item of sorted) {
      if (seen.has(item.value)) continue;
      seen.add(item.value);
      out.push({ value: item.value, ts: Number(item.ts || 0) });
      if (out.length >= MAX_RECENTS) break;
    }
    return out;
  }

  function getSortedTripPurposes() {
    const recents = getRecentPurposes();
    const seen = new Set();
    const ordered = [];
    for (const item of recents) {
      if (!seen.has(item.value)) {
        seen.add(item.value);
        ordered.push(item.value);
      }
    }
    for (const p of TRIP_PURPOSES) {
      if (!seen.has(p)) {
        seen.add(p);
        ordered.push(p);
      }
    }
    return ordered;
  }

  function recordPurposeUsage(purpose) {
    if (!purpose || !TRIP_PURPOSES.includes(purpose)) return;
    if (!Array.isArray(appData.recentPurposes)) appData.recentPurposes = [];
    appData.recentPurposes = [
      { value: purpose, ts: Date.now() },
      ...appData.recentPurposes.filter(x => x && x.value !== purpose)
    ];
    if (!appData.purposeCounts || typeof appData.purposeCounts !== 'object') appData.purposeCounts = {};
    appData.purposeCounts[purpose] = Number(appData.purposeCounts[purpose] || 0) + 1;
    saveData();
  }

  function formatRelativeDay(ts) {
    if (!ts) return '';
    const diffDays = Math.floor((Date.now() - Number(ts)) / 86400000);
    if (diffDays <= 0) return 'היום';
    if (diffDays === 1) return 'אתמול';
    if (diffDays <= 7) return `לפני ${diffDays} ימים`;
    return 'לאחרונה';
  }

  function parseVehicleInput(raw) {
    const s = String(raw || '').replace(/\s+/g, ' ').trim();
    if (!s) return { plate: '', nickname: '' };
    // Never accept a 9-digit national ID typed into the vehicle field
    if (/(?<!\d)\d(?:[\s-]?\d){8}(?!\d)/.test(s)) {
      return { plate: '', nickname: '' };
    }
    const match = s.match(/(?:צ\s*[-–—]?\s*)?(\d[\d-]{2,10}\d|\d{4,9})/);
    if (!match) {
      return { plate: '', nickname: s };
    }
    const plate = match[1].replace(/\D/g, '');
    if (plate.length < 4 || plate.length > 8) {
      return { plate: '', nickname: plate.length >= 9 ? '' : s };
    }
    const rest = (s.slice(0, match.index) + ' ' + s.slice(match.index + match[0].length))
      .replace(/[()[\]{}•|/\\]+/g, ' ')
      .replace(/^[\s\-–—:,]+|[\s\-–—:,]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    const nickname = rest && rest !== 'צ' && rest !== 'רכב' ? rest : '';
    return { plate, nickname };
  }

  function ensureVehicleSaved(plate, nickname) {
    const cleanPlate = String(plate || '').trim();
    const plateDigits = cleanPlate.replace(/\D/g, '');
    if (cleanPlate.length < 4 || plateDigits.length > 8) return false;
    if (!Array.isArray(appData.vehicles)) appData.vehicles = [];
    const cleanNick = String(nickname || '').trim();
    const existing = appData.vehicles.find(v => String(v.plate || '').trim() === cleanPlate);
    if (!existing) {
      appData.vehicles.push({ name: cleanNick || 'רכב', plate: cleanPlate });
      return true;
    }
    if (cleanNick && cleanNick !== 'רכב' && (!existing.name || existing.name === 'רכב')) {
      existing.name = cleanNick;
      if (Array.isArray(appData.recentVehicles)) {
        for (const rv of appData.recentVehicles) {
          if (rv && String(rv.plate || '').trim() === cleanPlate) {
            rv.name = cleanNick;
          }
        }
      }
      return true;
    }
    return false;
  }

  function recordVehicleUsage(plate, nickname) {
    const cleanPlate = String(plate || '').trim();
    const plateDigits = cleanPlate.replace(/\D/g, '');
    if (!cleanPlate || plateDigits.length > 8) return;
    const cleanNick = String(nickname || '').trim();
    ensureVehicleSaved(cleanPlate, cleanNick);
    const saved = (appData.vehicles || []).find(v => String(v.plate || '').trim() === cleanPlate);
    const name = (cleanNick && cleanNick !== 'רכב')
      ? cleanNick
      : String((saved && saved.name) || '').trim();
    if (!Array.isArray(appData.recentVehicles)) appData.recentVehicles = [];
    appData.recentVehicles = [
      { plate: cleanPlate, name, ts: Date.now() },
      ...appData.recentVehicles.filter(x => x && String(x.plate || '').trim() !== cleanPlate)
    ];
    saveData();
  }

  function getSortedVehicles() {
    const rawRecents = Array.isArray(appData.recentVehicles) ? appData.recentVehicles : [];
    const recents = rawRecents
      .filter(r => r && String(r.plate || '').trim())
      .slice()
      .sort((a, b) => Number(b.ts || 0) - Number(a.ts || 0));
    const savedMap = new Map((appData.vehicles || []).map(v => [String(v.plate || '').trim(), v]));
    const seen = new Set();
    const list = [];

    let recentCount = 0;
    for (const r of recents) {
      const p = String(r && r.plate || '').trim();
      if (!p || seen.has(p)) continue;
      if (recentCount >= MAX_RECENTS) break;
      seen.add(p);
      recentCount++;
      const saved = savedMap.get(p);
      list.push({
        plate: p,
        name: (saved && saved.name) || r.name || 'רכב',
        recentTs: Number(r.ts || 0),
        isSaved: Boolean(saved)
      });
    }
    for (const v of (appData.vehicles || [])) {
      const p = String(v && v.plate || '').trim();
      if (!p || seen.has(p)) continue;
      seen.add(p);
      list.push({
        plate: p,
        name: v.name || 'רכב',
        recentTs: 0,
        isSaved: true
      });
    }
    return list;
  }

  function recordPlaceUsage(place) {
    const clean = String(place || '').replace(/\s+/g, ' ').trim();
    if (clean.length < 2) return;
    if (!Array.isArray(appData.recentPlaces)) appData.recentPlaces = [];
    appData.recentPlaces = [
      { value: clean, ts: Date.now() },
      ...appData.recentPlaces.filter(x => x && x.value !== clean)
    ].slice(0, 30);
    saveData();
  }

  function cacheStationsFromApi(url, data) {
    try {
      const u = String(url || '').toLowerCase();
      if (!u.includes('suggestedstation') && !u.includes('/base/api/base/active')) return;
      const names = [];
      const walk = (node, depth) => {
        if (!node || depth > 4) return;
        if (Array.isArray(node)) {
          for (let i = 0; i < Math.min(node.length, 400); i++) walk(node[i], depth + 1);
          return;
        }
        if (typeof node === 'object') {
          const cand = node.description || node.name || '';
          if (typeof cand === 'string') {
            const c = cand.replace(/\s+/g, ' ').trim();
            if (c.length >= 2 && /[\u0590-\u05FF]/.test(c)) names.push(c);
          }
          if (Array.isArray(node.camps)) walk(node.camps, depth + 1);
        }
      };
      walk(data, 0);
      if (names.length === 0) return;
      const existing = new Set(Array.isArray(appData.cachedStations) ? appData.cachedStations : []);
      let added = 0;
      for (const n of names) {
        if (!existing.has(n) && existing.size < 600) {
          existing.add(n);
          added++;
        }
      }
      if (added > 0) {
        appData.cachedStations = Array.from(existing);
        saveData();
      }
    } catch (_) {}
  }

  function getAllPlaceCandidates() {
    const seen = new Set();
    const out = [];
    const push = (val, isRecent, sub) => {
      const clean = String(val || '').replace(/\s+/g, ' ').trim();
      if (clean.length < 2 || seen.has(clean)) return;
      seen.add(clean);
      out.push({ value: clean, label: clean, sub: sub || '', isRecent: Boolean(isRecent) });
    };

    for (const r of (appData.recentPlaces || [])) {
      if (r && r.value) push(r.value, true, formatRelativeDay(r.ts));
    }
    for (const r of (appData.routes || [])) {
      if (r) {
        push(r.origin, false, 'במסלולים שלי');
        if (r.stop) push(r.stop, false, 'עצירה שמורה');
        push(r.dest, false, 'במסלולים שלי');
      }
    }
    for (const st of (appData.cachedStations || [])) {
      push(st, false, 'SmartBase');
    }
    for (const bp of BUILTIN_PLACES) {
      push(bp, false, '');
    }
    return out;
  }

  function recordPersonUsage(id) {
    const cleanId = String(id || '').replace(/\D/g, '').slice(0, 9);
    if (cleanId.length !== 9 || cleanId === appData.myId) return;
    if (!Array.isArray(appData.recentPeople)) appData.recentPeople = [];
    appData.recentPeople = [
      { id: cleanId, ts: Date.now() },
      ...appData.recentPeople.filter(x => x && x.id !== cleanId)
    ].slice(0, 20);
    saveData();
  }

  function getSortedPeople() {
    const recents = Array.isArray(appData.recentPeople) ? appData.recentPeople : [];
    const byId = new Map((appData.people || []).map(p => [String(p.id || ''), p]));
    const seen = new Set();
    const out = [];
    for (const r of recents) {
      const p = byId.get(String(r && r.id || ''));
      if (p && !seen.has(p.id)) {
        seen.add(p.id);
        out.push({ ...p, isRecent: true, recentTs: Number(r.ts || 0) });
      }
    }
    for (const p of (appData.people || [])) {
      if (p && p.id && !seen.has(p.id)) {
        seen.add(p.id);
        out.push({ ...p, isRecent: false, recentTs: 0 });
      }
    }
    return out;
  }

  function autoSaveRouteIfNew(origin, stop, dest, purpose, tripType) {
    const o = String(origin || '').trim();
    const s = String(stop || '').trim();
    const d = String(dest || '').trim();
    if (!o || !d) return null;

    const existingIdx = appData.routes.findIndex(
      r => (r.origin || '').trim() === o && (r.stop || '').trim() === s && (r.dest || '').trim() === d
    );
    if (existingIdx !== -1) {
      appData.routes[existingIdx].purpose = purpose || appData.routes[existingIdx].purpose || 'תפקיד';
      appData.routes[existingIdx].tripType = tripType || appData.routes[existingIdx].tripType || 'נסיעה מנהלתית';
      saveData();
      return existingIdx;
    }

    const routeName = `${o}${s ? ` ◄ ${s}` : ''} ◄ ${d}`;
    appData.routes.unshift({
      name: routeName,
      origin: o,
      stop: s,
      dest: d,
      purpose: purpose || 'תפקיד',
      tripType: tripType || 'נסיעה מנהלתית'
    });
    saveData();
    showToast(`מסלול חדש נשמר אוטומטית: ${routeName}`);
    return 0;
  }

  const extState = {
    open: false,
    tab: 'fill',
    step: 1,
    editingMyId: !appData.myId,
    showAdvanced: false,
    selectedRouteIdx: appData.routes.length > 0 ? '0' : '',
    quickOrigin: appData.routes[0]?.origin || '',
    quickStop: appData.routes[0]?.stop || '',
    quickDest: appData.routes[0]?.dest || '',
    quickPurpose: appData.routes[0]?.purpose || 'תפקיד',
    quickTripType: appData.routes[0]?.tripType || 'נסיעה מנהלתית',
    selectedVehiclePlate: getSortedVehicles()[0]?.plate || '',
    newVehicleNickname: '',
    pendingNicknamePlate: '',
    driverChoice: 'me',
    driverPersonId: (getSortedPeople().find(p => !isPlaceholderPersonName(p)) || {}).id || '',
    driverCustomId: '',
    driverCustomName: '',
    cmdChoice: 'me',
    cmdPersonId: (getSortedPeople().find(p => !isPlaceholderPersonName(p)) || {}).id || '',
    cmdCustomId: '',
    cmdCustomName: '',
    dispChoice: 'person',
    dispPersonId: (getSortedPeople().find(p => !isPlaceholderPersonName(p)) || {}).id || '',
    dispCustomId: '',
    dispCustomName: '',
    quickOdometer: '',
    calibratingKey: null
  };

  // ---------------------------------------------------------------------------
  // 3. Direct React 18 Fiber Engine + DOM Fallback for smartbase.digital.idf.il
  // ---------------------------------------------------------------------------
  function getReactFiber(el) {
    if (!el || typeof el !== 'object') return null;
    const keys = Object.keys(el);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$')) {
        return el[k];
      }
    }
    return null;
  }

  function getReactProps(el) {
    if (!el || typeof el !== 'object') return null;
    const keys = Object.keys(el);
    for (let i = 0; i < keys.length; i++) {
      if (keys[i].startsWith('__reactProps$')) return el[keys[i]];
    }
    return null;
  }

  function getReactOnClick(el) {
    if (!el || typeof el !== 'object') return null;
    const rp = getReactProps(el);
    if (rp && typeof rp.onClick === 'function') return rp.onClick;
    const fiber = getReactFiber(el);
    if (fiber) {
      if (fiber.memoizedProps && typeof fiber.memoizedProps.onClick === 'function') {
        return fiber.memoizedProps.onClick;
      }
      if (fiber.pendingProps && typeof fiber.pendingProps.onClick === 'function') {
        return fiber.pendingProps.onClick;
      }
    }
    return null;
  }

  function safeReactClick(el) {
    if (!el) return false;
    const onClick = getReactOnClick(el);
    if (onClick) {
      try {
        onClick({ preventDefault() {}, stopPropagation() {}, persist() {}, target: el, currentTarget: el });
        return true;
      } catch (_) {}
    }
    robustClick(el);
    return true;
  }

  function apTrace(msg) {
    sessRec('trace', msg);
    try {
      if (!Array.isArray(window.__SB_QF_AUTOPILOT_TRACE__)) window.__SB_QF_AUTOPILOT_TRACE__ = [];
      window.__SB_QF_AUTOPILOT_TRACE__.push(msg);
      if (window.__SB_QF_AUTOPILOT_TRACE__.length > 30) {
        window.__SB_QF_AUTOPILOT_TRACE__ = window.__SB_QF_AUTOPILOT_TRACE__.slice(-30);
      }
    } catch (_) {}
  }

  function getContextProviderValue(fiber) {
    if (!fiber) return null;
    // In idle React 18, fiber.type._context._currentValue resets to createContext(defaultValue) (e.g. {}),
    // whereas fiber.memoizedProps.value ALWAYS holds the live committed Provider value!
    if (fiber.memoizedProps && fiber.memoizedProps.value !== undefined) {
      return fiber.memoizedProps.value;
    }
    if (fiber.pendingProps && fiber.pendingProps.value !== undefined) {
      return fiber.pendingProps.value;
    }
    return null;
  }

  function getSeedElementsForFiberWalk() {
    const seeds = [];
    const pushIf = el => { if (el && !el.closest('#sb-qf-host') && !seeds.includes(el)) seeds.push(el); };
    pushIf(document.getElementById('targetId'));
    pushIf(document.getElementById('vehicle-num'));
    pushIf(document.getElementById('continue'));
    pushIf(document.querySelector('.main-stepper'));
    const extras = document.querySelectorAll('#root input, #root button, #root p, body input, body button, body p');
    for (let i = 0; i < extras.length && seeds.length < 18; i++) {
      pushIf(extras[i]);
    }
    return seeds;
  }

  // Finds SmartBase's live Mission Context (Z.Provider in MissionSignature.js / CreateMission.js)
  function findMissionContext() {
    const seeds = getSeedElementsForFiberWalk();
    for (let i = 0; i < seeds.length; i++) {
      let f = getReactFiber(seeds[i]);
      for (let depth = 0; f && depth < 65; depth++, f = f.return) {
        const val = getContextProviderValue(f);
        if (
          val &&
          typeof val === 'object' &&
          typeof val.setStations === 'function' &&
          typeof val.setTargetId === 'function' &&
          typeof val.setFieldValidity === 'function'
        ) {
          return val;
        }
      }
    }
    return null;
  }

  // Finds SmartBase's live Swipper Context (lL.Provider in MobileRouter.js: viewIndex 0/1/2 + passToNextView)
  function findSwipperContext() {
    const seeds = getSeedElementsForFiberWalk();
    for (let i = 0; i < seeds.length; i++) {
      let f = getReactFiber(seeds[i]);
      for (let depth = 0; f && depth < 65; depth++, f = f.return) {
        const val = getContextProviderValue(f);
        if (
          val &&
          typeof val === 'object' &&
          typeof val.passToNextView === 'function' &&
          typeof val.viewIndex === 'number'
        ) {
          return val;
        }
      }
    }
    return null;
  }

  function normHeb(s) {
    return String(s || '').replace(/['\u05F3״"`]/g, '').replace(/\s+/g, ' ').trim();
  }

  function resolveStationName(query, options) {
    const q = String(query || '').trim();
    if (!q || !Array.isArray(options) || options.length === 0) return q;
    const nq = normHeb(q);
    let m = options.find(o => o && normHeb(o.description) === nq);
    if (m) return m.description;
    m = options.find(o => o && normHeb(o.description).startsWith(nq));
    if (m) return m.description;
    m = options.find(o => o && normHeb(o.description).includes(nq));
    if (m) return m.description;
    m = options.find(o => o && normHeb(o.description).length >= 3 && nq.includes(normHeb(o.description)));
    if (m) return m.description;
    return q;
  }

  const OFFICIAL_ROLE_DEFS = {
    1: {
      factorTypeId: 1,
      key: 'driver',
      role: 'נהג',
      customSelectorKey: 'driverId',
      exactHeadings: ['בחירת נהג'],
      fallbackHeadings: ['נהג'],
      legacySelectors: ['input[name="id"][id="1"]', 'input[id="1"]:not([name="phone"])', '[id="id 1"]', '#input-driver-id']
    },
    2: {
      factorTypeId: 2,
      key: 'disp',
      role: 'מפקד משלח',
      customSelectorKey: 'dispId',
      exactHeadings: ['בחירת מפקד משלח', 'בחירת משלח'],
      fallbackHeadings: ['מפקד משלח', 'משלח'],
      legacySelectors: ['input[name="id"][id="2"]', 'input[id="2"]:not([name="phone"])', '[id="id 2"]', '#input-disp-id']
    },
    3: {
      factorTypeId: 3,
      key: 'cmd',
      role: 'מפקד משימה',
      customSelectorKey: 'cmdId',
      exactHeadings: ['בחירת מפקד משימה', 'בחירת מפקד'],
      fallbackHeadings: ['מפקד משימה'],
      legacySelectors: ['input[name="id"][id="3"]', 'input[id="3"]:not([name="phone"])', '[id="id 3"]', '#input-cmd-id']
    }
  };

  function maskIdNumber(rawId) {
    const digits = String(rawId || '').replace(/\D/g, '');
    if (!digits) return '***';
    if (digits.length <= 3) return '*'.repeat(digits.length);
    return '*'.repeat(digits.length - 3) + digits.slice(-3);
  }

  function maskIdsInDiagText(str) {
    return String(str || '')
      .replace(/(?:\+|00)?972[\s()-]*0?[\d\s()-]{7,12}\d/g, '<PHONE>')
      .replace(/(?<!\d)\(?0\d{1,2}\)?[\s-]?\d{3}[\s-]?\d{4}(?!\d)/g, '<PHONE>')
      .replace(/(?<!\d)\(?0?5\d\)?[\s-]?\d{2,3}[\s-]?\d{2,4}[\s-]?\d{2,4}(?!\d)/g, '<PHONE>')
      .replace(/(?<!\d)\d(?:[\s-]?\d){6,8}(?!\d)/g, m => {
      const digits = m.replace(/\D/g, '');
      return digits.length >= 7 && digits.length <= 9 ? maskIdNumber(digits) : m;
    });
  }

  function maskIdRunsInText(str) {
    return String(str || '').replace(/(?<!\d)\d{8,9}(?!\d)/g, m => maskIdNumber(m));
  }

  function maskDigitsForLog(str) {
    return String(str || '').replace(/\d/g, '#').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  }

  function readDiagLog(key) {
    try {
      if (typeof localStorage === 'undefined' || !localStorage) return [];
      const raw = localStorage.getItem(key);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter(x => typeof x === 'string') : [];
    } catch (_) {
      return [];
    }
  }

  function appendDiagLog(key, line) {
    try {
      if (typeof localStorage === 'undefined' || !localStorage) return;
      const maxLen = typeof DIAG_LOG_MAX_ENTRIES === 'number' ? DIAG_LOG_MAX_ENTRIES : 150;
      const cleanLine = String(line || '').replace(/[\r\n]+/g, ' ').trim();
      if (!cleanLine) return;
      const entries = readDiagLog(key);
      entries.push(cleanLine);
      const capped = entries.length > maxLen ? entries.slice(-maxLen) : entries;
      localStorage.setItem(key, JSON.stringify(capped));
    } catch (_) {}
  }

  function formatDiagLogForCopy(key) {
    try {
      return readDiagLog(key).join('\n');
    } catch (_) {
      return '';
    }
  }

  function logQuickClose(code, fields) {
    try {
      const key = typeof QUICK_CLOSE_LOG_KEY === 'string' ? QUICK_CLOSE_LOG_KEY : 'sb_qf_quick_close_log';
      const ts = new Date().toISOString();
      const parts = [ts, String(code || 'event')];
      if (fields && typeof fields === 'object') {
        for (const [k, v] of Object.entries(fields)) {
          if (v === undefined || v === null || v === '') continue;
          const safeVal = String(v).replace(/[\r\n]+/g, ' ').trim();
          if (safeVal) parts.push(`${k}=${safeVal}`);
        }
      }
      appendDiagLog(key, parts.join(' '));
    } catch (_) {}
  }

  function roleCodeForLog(rawRole) {
    if (rawRole === 1 || rawRole === '1') return 'driver';
    if (rawRole === 2 || rawRole === '2') return 'dispatcher';
    if (rawRole === 3 || rawRole === '3') return 'mission_commander';
    const s = String(rawRole || '').replace(/\s+/g, ' ').trim();
    if (s === 'נהג' || s === 'driver') return 'driver';
    if (s === 'מפקד משימה' || s === 'מפקד' || s === 'cmd' || s === 'missionCommander' || s === 'mission_commander') return 'mission_commander';
    if (s === 'מפקד משלח' || s === 'משלח' || s === 'disp' || s === 'dispatcher') return 'dispatcher';
    return 'unknown';
  }

  const peopleSaveLogRecent = new Map();

  function logPeopleSave(info, opts) {
    try {
      const key = typeof PEOPLE_SAVE_LOG_KEY === 'string' ? PEOPLE_SAVE_LOG_KEY : 'sb_qf_people_save_log';
      const d = info && typeof info === 'object' ? info : {};
      const role = roleCodeForLog(d.role);
      const cleanId = String(d.id || '').replace(/\D/g, '');
      const idFound = cleanId.length === 9 ? 'yes' : 'no';
      const idMasked = cleanId ? maskIdNumber(cleanId) : 'none';
      const rawNameLen = typeof d.nameLen === 'number'
        ? Math.max(0, Math.floor(d.nameLen))
        : String(d.name || '').replace(/\s+/g, ' ').trim().length;
      const nameFound = rawNameLen > 0 ? 'yes' : 'no';
      const outcome = String(d.outcome || 'SKIPPED');
      const reason = String(d.reason || 'unknown').replace(/\s+/g, '_');
      const src = d.src ? String(d.src).replace(/\s+/g, '_') : '';

      const dedupeMs = opts && typeof opts.dedupeMs === 'number' ? opts.dedupeMs : 0;
      if (dedupeMs > 0) {
        const dedupeKey = `${src}|${role}|${idFound}|${idMasked}|${nameFound}|${rawNameLen}|${outcome}|${reason}`;
        const now = Date.now();
        const prev = peopleSaveLogRecent.get(dedupeKey);
        if (prev && now - prev < dedupeMs) return;
        peopleSaveLogRecent.set(dedupeKey, now);
        if (peopleSaveLogRecent.size > 200) peopleSaveLogRecent.clear();
      }

      const ts = new Date().toISOString();
      const line = `${ts} role=${role} id_found=${idFound} id=${idMasked} name_found=${nameFound} name_len=${rawNameLen} outcome=${outcome} reason=${reason}${src ? ` src=${src}` : ''}`;
      appendDiagLog(key, line);
    } catch (_) {}
  }

  function normalizeTeamRole(rawRole) {
    if (rawRole === 1 || rawRole === '1') return 'נהג';
    if (rawRole === 2 || rawRole === '2') return 'מפקד משלח';
    if (rawRole === 3 || rawRole === '3') return 'מפקד משימה';
    const s = String(rawRole || '').replace(/\s+/g, ' ').trim();
    if (!s) return null;
    if (s === 'נהג' || s === 'driver') return 'נהג';
    if (s === 'מפקד משימה' || s === 'מפקד' || s === 'cmd' || s === 'missionCommander') return 'מפקד משימה';
    if (s === 'מפקד משלח' || s === 'משלח' || s === 'disp' || s === 'dispatcher') return 'מפקד משלח';
    return null;
  }

  function sanitizeResolvedPersonName(rawName) {
    let s = String(rawName || '').replace(/\s+/g, ' ').trim();
    if (!s) return '';
    s = s.replace(/^[✓✔•\-:\s]+/, '');
    s = s.replace(/^זוהה ב-?SmartBase\s*:\s*/i, '');
    s = s.replace(/^שם(?:\s+מלא)?\s*:\s*/, '');
    s = s.replace(/\s*\(\s*\d{4,9}\s*\)\s*$/, '');
    s = s.replace(/\s*\(\s*(נהג|משלח|מפקד משלח|מפקד משימה|צוות)\s*\)\s*$/, '');
    s = s.replace(/\s*[-–—]\s*\d{4,9}\s*$/, '');
    return s.replace(/\s+/g, ' ').trim();
  }

  function isPlaceholderPersonName(nameOrObj) {
    if (!nameOrObj) return true;
    const isObj = typeof nameOrObj === 'object';
    if (isObj && Boolean(nameOrObj.needsName)) return true;
    const raw = String(isObj ? nameOrObj.name : nameOrObj || '').replace(/\s+/g, ' ').trim();
    if (!raw || raw.length < 2) return true;
    if (raw === 'ממתין לשם') return true;
    if (/^(משלח|נהג|מפקד משימה|מפקד משלח|מפקד לילה|חבר צוות|צוות)(\s*\(\d{4}\))?$/.test(raw)) return true;
    if (/^ת["״']?ז/.test(raw)) return true;
    return false;
  }

  function isValidResolvedPersonName(rawName) {
    const clean = sanitizeResolvedPersonName(rawName);
    if (!clean || clean.length < 2 || clean.length > 60) return false;
    if (!/[\u0590-\u05FF]/.test(clean)) return false;
    if (isPlaceholderPersonName(clean)) return false;
    if (/\d{4,}/.test(clean)) return false;
    if (/(?:^|[\s\-–—:.,()]+)(?:בחירת|אני|תעודת\s+זהות|מס['\u05F3״"]?\s*נייד|נייד|טלפון|הזן|לא\s+זוה\S*|לא\s+נמצא\S*|לא\s+תקין|לא\s+תקינה|לא\s+קיים|שגיאה|טוען|ממתין|הושלם\s+אוטומטית|ק["״׳']?מ|ענ["״׳']?א|שדה\s+חובה)(?:$|[\s\-–—:.,()]+)/.test(clean)) {
      return false;
    }
    return true;
  }

  function extractOfficialNameFromObj(off) {
    if (!off || typeof off !== 'object') return '';
    const combined = `${off.firstName || off.factorFirstName || ''} ${off.lastName || off.factorLastName || ''}`
      .replace(/\s+/g, ' ')
      .trim();
    if (combined) return combined;
    return String(off.fullName || off.displayName || off.name || '').replace(/\s+/g, ' ').trim();
  }

  function extractOfficialIdFromObj(off) {
    if (!off || typeof off !== 'object') return '';
    const raw = off.id ?? off.tz ?? off.idNumber ?? off.nationalId ?? '';
    const digits = String(raw).replace(/\D/g, '');
    if (digits.length === 7 || digits.length === 8) {
      return digits.padStart(9, '0');
    }
    return digits;
  }

  function upsertSavedPersonFullName(idVal, fullName, rawRole, logOpts) {
    const cleanId = String(idVal || '').replace(/\D/g, '');
    const cleanName = sanitizeResolvedPersonName(fullName);
    const canonicalRole = normalizeTeamRole(rawRole);
    const lOpts = logOpts && typeof logOpts === 'object' ? logOpts : {};
    const emitLog = (outcome, reason) => {
      try {
        if (typeof logPeopleSave === 'function') {
          logPeopleSave({
            role: canonicalRole || rawRole,
            id: cleanId,
            nameLen: cleanName.length,
            outcome,
            reason,
            src: lOpts.src || ''
          }, lOpts.dedupeMs ? { dedupeMs: lOpts.dedupeMs } : undefined);
        }
      } catch (_) {}
    };

    if (cleanId.length !== 9) {
      emitLog('REJECTED', 'no_id');
      return { changed: false, learnedName: false };
    }
    if (!canonicalRole) {
      emitLog('REJECTED', 'role_unknown');
      return { changed: false, learnedName: false };
    }
    if (!isValidResolvedPersonName(cleanName)) {
      emitLog('REJECTED', 'name_invalid');
      return { changed: false, learnedName: false };
    }
    if (cleanId === appData.myId) {
      emitLog('SKIPPED', 'already_exists');
      return { changed: false, learnedName: false };
    }

    const existingIdx = appData.people.findIndex(p => p && String(p.id || '').replace(/\D/g, '') === cleanId);
    if (existingIdx !== -1) {
      const existing = appData.people[existingIdx];
      const existingHasRealName = !isPlaceholderPersonName(existing);
      const nextName = existingHasRealName ? String(existing.name || '').trim() : cleanName;
      const existingRoleStr = String(existing.role || '').trim();
      const isHistorySrc = lOpts.src === 'history';
      // History must never change or assign the role of an already-saved person
      const nextRole = isHistorySrc ? existing.role : (existingRoleStr || canonicalRole);
      const shouldClearNeedsName = !existingHasRealName && Object.prototype.hasOwnProperty.call(existing, 'needsName');
      const changed =
        existing.id !== cleanId ||
        existing.name !== nextName ||
        existing.role !== nextRole ||
        shouldClearNeedsName;

      if (!changed) {
        emitLog('SKIPPED', 'already_exists');
        return { changed: false, learnedName: false };
      }

      // Preserve existing manually added fields and non-empty role; only fill missing name/role
      const updated = { ...existing, id: cleanId, name: nextName, role: nextRole };
      if (shouldClearNeedsName) delete updated.needsName;
      appData.people[existingIdx] = updated;
      emitLog('SAVED', 'updated');
      return { changed: true, learnedName: existingHasRealName ? false : cleanName };
    }

    // Auto-learn saves ONLY ID number and full name, filed under team role (driver / mission commander / dispatcher)
    appData.people.push({ id: cleanId, name: cleanName, role: canonicalRole });
    emitLog('SAVED', 'new');
    return { changed: true, learnedName: cleanName };
  }

  function matchesRoleCardHeading(text, factorTypeId) {
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    if (!t || t.length > 48) return false;
    const def = OFFICIAL_ROLE_DEFS[factorTypeId];
    if (!def) return false;
    if (def.exactHeadings.includes(t) || def.fallbackHeadings.includes(t)) return true;
    if (factorTypeId === 1) return t.includes('נהג') && !t.includes('מפקד') && !t.includes('משלח') && !t.includes('אני');
    if (factorTypeId === 2) return t.includes('משלח') && !t.includes('אני');
    if (factorTypeId === 3) return t.includes('מפקד משימה') && !t.includes('משלח') && !t.includes('אני');
    return false;
  }

  function countDistinctRoleHeadingsIn(container) {
    if (!container || typeof container.querySelectorAll !== 'function') return 0;
    const found = new Set();
    const nodes = container.querySelectorAll('h1, h2, h3, h4, h5, h6, p, span, div, label, mat-card-title');
    for (let i = 0; i < nodes.length; i++) {
      const el = nodes[i];
      if (el.children.length > 0) continue;
      if (el.closest('button, [role="button"], input, select, textarea, #sb-qf-host')) continue;
      const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!t || t.length > 48) continue;
      for (const fid of [1, 2, 3]) {
        if (matchesRoleCardHeading(t, fid)) found.add(fid);
      }
      if (found.size >= 2) return found.size;
    }
    return found.size;
  }

  function isPhoneInput(el) {
    if (!el || el.nodeType !== 1) return false;
    const name = String(el.getAttribute('name') || '').toLowerCase();
    const id = String(el.getAttribute('id') || '').toLowerCase();
    const type = String(el.getAttribute('type') || '').toLowerCase();
    const inputMode = String(el.getAttribute('inputmode') || '').toLowerCase();
    const autoComplete = String(el.getAttribute('autocomplete') || '').toLowerCase();
    const lbl = getAccessibleLabel(el);
    const hasIdHint = /תעודת זהות|ת["״']?ז|ת\.ז|מספר זהות|\bid\b/i.test(lbl) || name === 'id';
    if (/phone|mobile|cell|telephone/i.test(name) || /phone|mobile|cell/i.test(id)) return true;
    if ((inputMode === 'tel' || autoComplete === 'tel') && !hasIdHint) return true;
    if (type === 'tel' && !hasIdHint) return true;
    if (!hasIdHint && /נייד|טלפון|phone|mobile/i.test(lbl)) return true;
    return false;
  }

  function findIdInputInContainer(cardEl) {
    if (!cardEl || typeof cardEl.querySelectorAll !== 'function') return null;
    const candidates = Array.from(
      cardEl.querySelectorAll('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="submit"]):not([type="button"]):not(.MuiSelect-nativeInput)')
    ).filter(el => !el.closest('#sb-qf-host') && isVisible(el) && !el.disabled && !el.readOnly && !isPhoneInput(el));

    if (candidates.length === 0) return null;

    const scoreCandidate = (el) => {
      let score = 0;
      const name = String(el.getAttribute('name') || '').toLowerCase();
      const id = String(el.getAttribute('id') || '').toLowerCase();
      const inputMode = String(el.getAttribute('inputmode') || '').toLowerCase();
      const maxLen = String(el.getAttribute('maxlength') || '');
      const lbl = getAccessibleLabel(el);
      if (name === 'id' || id.includes('id')) score += 6;
      if (/תעודת זהות|ת["״']?ז|ת\.ז|מספר זהות/i.test(lbl)) score += 8;
      if (inputMode === 'numeric' || maxLen === '9') score += 4;
      if ((el.type || '').toLowerCase() === 'text' || (el.type || '').toLowerCase() === 'number') score += 2;
      return score;
    };

    candidates.sort((a, b) => scoreCandidate(b) - scoreCandidate(a));
    return candidates[0] || null;
  }

  function findOfficialRoleCard(factorTypeId) {
    const def = OFFICIAL_ROLE_DEFS[factorTypeId];
    if (!def) return null;

    const allLeafNodes = Array.from(
      document.querySelectorAll('h1, h2, h3, h4, h5, h6, p, span, div, label, mat-card-title')
    ).filter(el => !el.closest('#sb-qf-host') && el.children.length === 0 && isVisible(el));

    const nonButtonHeadings = allLeafNodes.filter(el => !el.closest('button, [role="button"], a, input, label[for]'));
    const exactPrimary = nonButtonHeadings.filter(el => def.exactHeadings.includes(el.textContent.replace(/\s+/g, ' ').trim()));
    const exactFallback = nonButtonHeadings.filter(el => def.fallbackHeadings.includes(el.textContent.replace(/\s+/g, ' ').trim()));
    const fuzzyHeading = nonButtonHeadings.filter(el => matchesRoleCardHeading(el.textContent, factorTypeId));
    const buttonFallback = Array.from(document.querySelectorAll('button, [role="button"]'))
      .filter(el => !el.closest('#sb-qf-host') && isVisible(el) && def.exactHeadings.includes(el.textContent.replace(/\s+/g, ' ').trim()));

    const anchors = [...exactPrimary, ...exactFallback, ...fuzzyHeading, ...buttonFallback];
    const seenAnchors = new Set();

    let bestCardWithoutInput = null;
    for (const anchor of anchors) {
      if (seenAnchors.has(anchor)) continue;
      seenAnchors.add(anchor);

      let cur = anchor.parentElement;
      for (let depth = 0; cur && cur !== document.body && cur !== document.documentElement && depth < 8; depth++) {
        if (countDistinctRoleHeadingsIn(cur) >= 2) break;
        const rect = cur.getBoundingClientRect();
        if (rect.height >= window.innerHeight * 0.92) break;
        if (findIdInputInContainer(cur)) return cur;
        if (
          !bestCardWithoutInput &&
          rect.height >= 55 &&
          (cur.querySelector('button, [role="button"], input') || cur.textContent.trim().length > anchor.textContent.trim().length + 2)
        ) {
          bestCardWithoutInput = cur;
        }
        cur = cur.parentElement;
      }
    }
    return bestCardWithoutInput;
  }

  function findOfficialIdInput(factorTypeId) {
    const def = OFFICIAL_ROLE_DEFS[factorTypeId];
    if (!def) return null;

    // 1. Primary: locate by role card heading (בחירת נהג / בחירת מפקד משימה / בחירת מפקד משלח)
    const card = findOfficialRoleCard(factorTypeId);
    if (card) {
      const cardInput = findIdInputInContainer(card);
      if (cardInput) return cardInput;
    }

    // 2. Calibrated custom selector fallback
    const customSel = appData.customSelectors && appData.customSelectors[def.customSelectorKey];
    if (customSel) {
      try {
        const el = document.querySelector(customSel);
        if (el && !el.closest('#sb-qf-host') && isVisible(el) && !el.disabled && !el.readOnly && !isPhoneInput(el)) {
          return el;
        }
      } catch (_) {}
    }

    // 3. Legacy SmartBase / demo selector fallback
    for (const sel of def.legacySelectors) {
      try {
        const el = Array.from(document.querySelectorAll(sel))
          .find(n => !n.closest('#sb-qf-host') && isVisible(n) && !n.disabled && !n.readOnly && !isPhoneInput(n));
        if (el) return el;
      } catch (_) {}
    }
    return null;
  }

  function inspectStep2OfficialFields() {
    const report = [];
    for (const fid of [1, 2, 3]) {
      const def = OFFICIAL_ROLE_DEFS[fid];
      const card = findOfficialRoleCard(fid);
      const input = findOfficialIdInput(fid);
      const headingEl = card
        ? Array.from(card.querySelectorAll('h1, h2, h3, h4, h5, h6, p, span, div'))
            .find(el => el.children.length === 0 && !el.closest('button, [role="button"]') && matchesRoleCardHeading(el.textContent, fid))
        : null;
      report.push({
        factorTypeId: fid,
        role: def.role,
        cardFound: Boolean(card),
        cardHeading: headingEl ? maskIdsInDiagText(headingEl.textContent.replace(/\s+/g, ' ').trim()) : '',
        inputFound: Boolean(input),
        attrs: input
          ? {
              tag: input.tagName.toLowerCase(),
              type: input.getAttribute('type') || '',
              name: maskIdsInDiagText(input.getAttribute('name') || ''),
              id: maskIdsInDiagText(input.getAttribute('id') || ''),
              ariaLabel: maskIdsInDiagText(input.getAttribute('aria-label') || ''),
              placeholder: maskIdsInDiagText(input.getAttribute('placeholder') || ''),
              inputMode: input.getAttribute('inputmode') || '',
              maskedValue: input.value ? maskIdNumber(input.value) : ''
            }
          : null
      });
    }
    return report;
  }
  window.__SB_QF_INSPECT_STEP2__ = inspectStep2OfficialFields;

  function extractResolvedNameFromRoleCard(cardEl, idInput) {
    if (!cardEl || typeof cardEl.querySelectorAll !== 'function') return '';

    // 1. Check readonly / name inputs inside the card (excluding the ID input and phone inputs)
    const otherInputs = Array.from(cardEl.querySelectorAll('input'))
      .filter(el => el !== idInput && !el.closest('#sb-qf-host') && isVisible(el) && !isPhoneInput(el));
    let firstNameVal = '';
    let lastNameVal = '';
    for (const inp of otherInputs) {
      const val = String(inp.value || '').replace(/\s+/g, ' ').trim();
      if (!val) continue;
      const nAttr = `${inp.getAttribute('name') || ''} ${inp.getAttribute('id') || ''}`.toLowerCase();
      if (/firstname|first_name/.test(nAttr)) { firstNameVal = val; continue; }
      if (/lastname|last_name/.test(nAttr)) { lastNameVal = val; continue; }
      if (isValidResolvedPersonName(val)) return sanitizeResolvedPersonName(val);
    }
    if (firstNameVal || lastNameVal) {
      const combined = `${firstNameVal} ${lastNameVal}`.replace(/\s+/g, ' ').trim();
      if (isValidResolvedPersonName(combined)) return sanitizeResolvedPersonName(combined);
    }

    // 2. Check visible text elements inside the card (resolved-name badges, chips, paragraphs; exclude MUI helper/error/alert text)
    const textEls = Array.from(cardEl.querySelectorAll('p, span, div, strong, b, h4, h5, h6'))
      .filter(el => {
        if (!isVisible(el) || el.closest('#sb-qf-host')) return false;
        if (el.closest('button, [role="button"], label, a')) return false;
        if (el.closest('.MuiFormHelperText-root, .Mui-error, [role="alert"], [class*="FormHelperText"]')) return false;
        if (el.querySelector('input, button, select, textarea')) return false;
        return el.children.length <= 2;
      });

    const scored = [];
    for (const el of textEls) {
      const raw = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!raw || raw.length > 90) continue;
      if (matchesRoleCardHeading(raw, 1) || matchesRoleCardHeading(raw, 2) || matchesRoleCardHeading(raw, 3)) continue;
      const sanitized = sanitizeResolvedPersonName(raw);
      if (!isValidResolvedPersonName(sanitized)) continue;

      let score = 0;
      const idCls = `${el.id || ''} ${typeof el.className === 'string' ? el.className : ''}`.toLowerCase();
      if (/resolved|name|chip|official|factor|user|person/.test(idCls)) score += 10;
      if (raw.includes('זוהה') || raw.includes('✓')) score += 6;
      if (sanitized.split(' ').length >= 2) score += 5;
      if (el.children.length === 0) score += 3;
      if (idInput && typeof idInput.compareDocumentPosition === 'function' && (idInput.compareDocumentPosition(el) & 4)) {
        score += 4;
      }
      scored.push({ name: sanitized, score });
    }

    scored.sort((a, b) => b.score - a.score);
    return scored.length > 0 ? scored[0].name : '';
  }

  let pendingLookupTicketContext = '';
  function getCurrentPendingTicketContext() {
    try {
      const hash = (typeof location !== 'undefined' && location && location.hash) ? String(location.hash) : '';
      const m = hash.match(/#\/(?:task|ticket|mission|workcard)\/(\d{3,12})/i);
      if (m) return m[1];
      const txt = document.body ? (document.body.innerText || document.body.textContent || '') : '';
      const idM = txt.match(/מס['\u05F3״]?\s*נסיעה\s*[-–:]?\s*(\d{3,12})/);
      if (idM) return idM[1];
    } catch (_) {}
    return '';
  }

  function syncPendingLookupTicketContext() {
    if (!appData.pendingNameLookup || typeof appData.pendingNameLookup !== 'object') return false;
    const keys = Object.keys(appData.pendingNameLookup);
    if (keys.length === 0) return false;
    const curTicket = getCurrentPendingTicketContext();
    if (!curTicket) return false;
    if (!pendingLookupTicketContext) {
      pendingLookupTicketContext = curTicket;
      return false;
    }
    if (pendingLookupTicketContext !== curTicket) {
      // The ticket we just created (its id was captured from SmartBase's create response) is exactly the one whose crew we want to pair.
      const createdId = String(window.__SB_QF_LAST_CREATED_TICKET_ID__ || '');
      if (createdId && createdId === String(curTicket)) {
        pendingLookupTicketContext = curTicket;
        return false;
      }
      appData.pendingNameLookup = {};
      pendingLookupTicketContext = curTicket;
      return true;
    }
    return false;
  }

  function extractStep2ResolvedOfficialsFromDom() {
    const out = [];
    for (const fid of [1, 2, 3]) {
      const def = OFFICIAL_ROLE_DEFS[fid];
      const card = findOfficialRoleCard(fid);
      if (!card) continue;
      const idInput = findIdInputInContainer(card);
      const inputDigits = idInput ? String(idInput.value || '').replace(/\D/g, '') : '';
      const pending = (appData.pendingNameLookup && appData.pendingNameLookup[def.key])
        ? String(appData.pendingNameLookup[def.key] || '').replace(/\D/g, '')
        : '';

      // If the input has digits that differ from pendingNameLookup for this role, clear stale lookup
      if (inputDigits && pending && inputDigits !== pending) {
        delete appData.pendingNameLookup[def.key];
        try {
          if (typeof logPeopleSave === 'function') {
            logPeopleSave({ role: def.role, id: inputDigits, nameLen: 0, outcome: 'REJECTED', reason: 'id_mismatch', src: 'step2_dom' }, { dedupeMs: 15000 });
          }
        } catch (_) {}
      }

      let idVal = inputDigits;
      if (idVal.length !== 9 && !inputDigits && pending.length === 9) {
        idVal = pending;
      }
      if (idVal.length !== 9 && !idInput) {
        const m = (card.textContent || '').match(/\b(\d{9})\b/);
        if (m) idVal = m[1];
      }
      const resolvedName = extractResolvedNameFromRoleCard(card, idInput);
      if (idVal.length !== 9) {
        if (resolvedName || inputDigits) {
          try {
            if (typeof logPeopleSave === 'function') {
              logPeopleSave({ role: def.role, id: idVal, nameLen: sanitizeResolvedPersonName(resolvedName).length, outcome: 'SKIPPED', reason: 'no_id_chip', src: 'step2_dom' }, { dedupeMs: 15000 });
            }
          } catch (_) {}
        }
        continue;
      }

      if (isValidResolvedPersonName(resolvedName)) {
        out.push({ factorTypeId: fid, key: def.key, role: def.role, id: idVal, name: resolvedName });
      } else {
        try {
          if (typeof logPeopleSave === 'function') {
            logPeopleSave({ role: def.role, id: idVal, nameLen: sanitizeResolvedPersonName(resolvedName).length, outcome: 'REJECTED', reason: 'name_invalid', src: 'step2_dom' }, { dedupeMs: 15000 });
          }
        } catch (_) {}
      }
    }
    return out;
  }

  function isFirstWorkTicketPage() {
    const bodyText = document.body ? (document.body.innerText || document.body.textContent || '') : '';
    if (!bodyText) return false;
    const isCreationWizard =
      bodyText.includes('שיבוץ רכב וצוות') ||
      bodyText.includes('בחירת מפקד משלח') ||
      bodyText.includes('תכנון הנסיעה') ||
      bodyText.includes('לאן נוסעים?');
    if (isCreationWizard) return false;
    return (
      bodyText.includes('צוות משימה') ||
      bodyText.includes('צוות המשימה') ||
      bodyText.includes('צוות הנסיעה') ||
      bodyText.includes('פרטי הרכב') ||
      bodyText.includes('סטטוס הבקשה') ||
      bodyText.includes('פרטי המשימה') ||
      bodyText.includes('פרטי הנסיעה')
    );
  }

  function parseRolesList(text) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean || clean.length > 60) return [];
    return clean
      .split(/[,/•|]+|\s+ו(?=(?:מפקד|נהג|משלח))/)
      .map(part => normalizeTeamRole(part.trim()))
      .filter(Boolean);
  }

  function getNextElementSiblingSafe(el) {
    if (!el) return null;
    if (el.nextElementSibling) return el.nextElementSibling;
    if (!el.parentElement || !el.parentElement.children) return null;
    const kids = Array.from(el.parentElement.children);
    const idx = kids.indexOf(el);
    return idx >= 0 && idx + 1 < kids.length ? kids[idx + 1] : null;
  }

  function extractOpenTicketCrewNamesByRole() {
    const result = {};
    if (!isFirstWorkTicketPage()) return result;

    const crewHeadings = ['צוות משימה', 'צוות המשימה', 'צוות הנסיעה', 'משתתפים', 'גורמים מאשרים'];

    // Prefer the bottom crew section container on the first work-ticket page
    let scanRoot = document.body;
    try {
      const headingCandidates = Array.from(document.querySelectorAll('*'))
        .filter(el => !el.closest('#sb-qf-host') && el.children.length === 0 && isDisplayedInDom(el))
        .filter(el => {
          const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
          return crewHeadings.includes(t);
        });
      for (const hEl of headingCandidates) {
        let cur = hEl.parentElement;
        for (let d = 0; cur && cur !== document.body && d < 5; d++, cur = cur.parentElement) {
          const ct = (cur.textContent || '').replace(/\s+/g, ' ');
          if (/(נהג|מפקד משימה|מפקד משלח|משלח)/.test(ct)) {
            scanRoot = cur;
            break;
          }
        }
        if (scanRoot !== document.body) break;
      }
    } catch (_) {}

    const scanContainer = (rootEl) => {
      if (!rootEl) return;
      const allNodes = Array.from(rootEl.querySelectorAll('*'))
        .filter(el =>
          !el.closest('#sb-qf-host') &&
          !el.closest('button, input, select, textarea, a[href^="tel:"], .MuiFormHelperText-root, .Mui-error, [role="alert"], [class*="FormHelperText"]') &&
          el.children.length === 0 &&
          isDisplayedInDom(el)
        );

      const isRoleOrHeadingText = (t) => {
        const c = String(t || '').replace(/\s+/g, ' ').trim();
        if (!c) return true;
        if (crewHeadings.includes(c)) return true;
        return parseRolesList(c).length > 0;
      };

      const recordRoles = (roles, rawName) => {
        if (!isValidResolvedPersonName(rawName)) return;
        const cleanName = sanitizeResolvedPersonName(rawName);
        for (const roleLabel of roles) {
          if (!result[roleLabel]) result[roleLabel] = cleanName;
        }
      };

      for (const roleNode of allNodes) {
        const txt = (roleNode.textContent || '').replace(/\s+/g, ' ').trim();
        if (!txt || txt.length > 80) continue;

        // 1. Inline "role: name" / "role - name" / "name - role" / "שם הנהג - name"
        //    Keep hyphens inside Hebrew names (e.g. אבי-חי) intact by requiring spaces around ASCII '-'
        const namedPrefixMatch = txt.match(/^שם\s+(?:ה)?(נהג|מפקד משימה|מפקד משלח|משלח)\s*(?::|\s[-–—]\s|[–—])\s*(.+)$/);
        if (namedPrefixMatch) {
          const r = normalizeTeamRole(namedPrefixMatch[1]);
          if (r) recordRoles([r], namedPrefixMatch[2]);
          continue;
        }
        const splitMatch = txt.match(/^(.+?)(?:\s*:\s*|\s+[-–—•]\s+|\s*[–—•]\s*)(.+)$/);
        if (splitMatch) {
          const leftRoles = parseRolesList(splitMatch[1]);
          const rightRoles = parseRolesList(splitMatch[2]);
          if (leftRoles.length > 0 && isValidResolvedPersonName(splitMatch[2])) {
            recordRoles(leftRoles, splitMatch[2]);
            continue;
          }
          if (rightRoles.length > 0 && isValidResolvedPersonName(splitMatch[1])) {
            recordRoles(rightRoles, splitMatch[1]);
            continue;
          }
        }

        // 2. Role label element paired with sibling or enclosing crew-row name element
        const matchedRoles = parseRolesList(txt);
        if (matchedRoles.length === 0) continue;

        let nameText = '';
        if (roleNode.previousElementSibling && isDisplayedInDom(roleNode.previousElementSibling)) {
          const cand = (roleNode.previousElementSibling.textContent || '').replace(/\s+/g, ' ').trim();
          if (!isRoleOrHeadingText(cand) && isValidResolvedPersonName(cand)) nameText = cand;
        }
        if (!isValidResolvedPersonName(nameText)) {
          const nextSib = getNextElementSiblingSafe(roleNode);
          if (nextSib && isDisplayedInDom(nextSib)) {
            const cand = (nextSib.textContent || '').replace(/\s+/g, ' ').trim();
            if (!isRoleOrHeadingText(cand) && isValidResolvedPersonName(cand)) nameText = cand;
          }
        }
        if (!isValidResolvedPersonName(nameText) && roleNode.parentElement) {
          const sibTexts = Array.from(roleNode.parentElement.children)
            .filter(c => c !== roleNode && isDisplayedInDom(c))
            .map(c => (c.textContent || '').replace(/\s+/g, ' ').trim())
            .filter(t => !isRoleOrHeadingText(t) && isValidResolvedPersonName(t));
          if (sibTexts.length > 0) nameText = sibTexts[0];
        }
        if (!isValidResolvedPersonName(nameText)) {
          let row = roleNode.parentElement;
          for (let depth = 0; depth < 3 && row && row !== document.body && row !== rootEl; depth++, row = row.parentElement) {
            const rowTxt = (row.textContent || '').replace(/\s+/g, ' ').trim();
            if (rowTxt.length > 220) break;
            if (row.querySelectorAll('a[href^="tel:"]').length > 1) break;
            const roleLeavesInRow = Array.from(row.querySelectorAll('*'))
              .filter(el => el !== roleNode && el.children.length === 0 && isDisplayedInDom(el) && parseRolesList(el.textContent).length > 0);
            if (roleLeavesInRow.length > 0) break;
            const candNames = Array.from(row.querySelectorAll('*'))
              .filter(el =>
                el !== roleNode &&
                el.children.length === 0 &&
                !el.closest('button, a[href^="tel:"], #sb-qf-host') &&
                isDisplayedInDom(el)
              )
              .map(el => (el.textContent || '').replace(/\s+/g, ' ').trim())
              .filter(t => !isRoleOrHeadingText(t) && isValidResolvedPersonName(t));
            if (candNames.length > 0) {
              nameText = candNames[0];
              break;
            }
          }
        }
        if (!isValidResolvedPersonName(nameText)) continue;

        recordRoles(matchedRoles, nameText);
      }
    };

    scanContainer(scanRoot);
    if (Object.keys(result).length === 0 && scanRoot !== document.body) {
      scanContainer(document.body);
    }
    return result;
  }

  function resolveOfficialNameNow(factorTypeId, rawId) {
    const cleanId = String(rawId || '').replace(/\D/g, '');
    if (cleanId.length !== 9) return '';

    // 1. Check live SmartBase React MissionContext officials
    try {
      const missionCtx = findMissionContext();
      if (missionCtx && missionCtx.officials && typeof missionCtx.officials === 'object') {
        const direct = missionCtx.officials[factorTypeId] || missionCtx.officials[String(factorTypeId)];
        if (direct && extractOfficialIdFromObj(direct) === cleanId) {
          const directName = extractOfficialNameFromObj(direct);
          if (isValidResolvedPersonName(directName)) return sanitizeResolvedPersonName(directName);
        }
        for (const off of Object.values(missionCtx.officials)) {
          if (off && extractOfficialIdFromObj(off) === cleanId) {
            const name = extractOfficialNameFromObj(off);
            if (isValidResolvedPersonName(name)) return sanitizeResolvedPersonName(name);
          }
        }
      }
    } catch (_) {}

    // 2. Fallback: check Step 2 role card DOM (only bind to the exact ID currently in this field)
    try {
      const card = findOfficialRoleCard(factorTypeId);
      if (card) {
        const idInput = findIdInputInContainer(card);
        const inputDigits = idInput ? String(idInput.value || '').replace(/\D/g, '') : '';
        const cardHasSameId = idInput
          ? inputDigits === cleanId
          : new RegExp(`(?:^|\\D)${cleanId}(?:\\D|$)`).test(card.textContent || '');
        if (cardHasSameId) {
          const domName = extractResolvedNameFromRoleCard(card, idInput);
          if (isValidResolvedPersonName(domName)) return domName;
        }
      }
    } catch (_) {}

    return '';
  }

  // IDs typed in step 2 for which SmartBase returned no name; the real name is read later from the ticket's crew section.
  const crewIdHints = {};
  const pairingExcludedTickets = {};
  function setCrewIdHint(roleKey, id) { try { crewIdHints[roleKey] = { id: String(id || '').replace(/\D/g, ''), ts: Date.now() }; } catch (_) {} }
  function getCrewIdHint(roleKey) {
    const h = crewIdHints[roleKey];
    if (!h || !h.id || Date.now() - h.ts > 45 * 60 * 1000) return '';
    return h.id;
  }
  function learnNamesFromSmartBaseState(forceCrew) {
    const learned = [];
    let dirty = false;

    if (syncPendingLookupTicketContext()) {
      dirty = true;
    }

    const record = (idVal, fullName, rawRole, src) => {
      const res = upsertSavedPersonFullName(idVal, fullName, rawRole, { src: src || 'learn', dedupeMs: 15000 });
      if (res.changed) dirty = true;
      if (res.learnedName) learned.push(res.learnedName);
    };

    try {
      // 1. Primary: SmartBase MissionContext officials (driver / mission commander / dispatcher only)
      const missionCtxRolesById = {};
      const missionCtx = findMissionContext();
      if (missionCtx && missionCtx.officials && typeof missionCtx.officials === 'object') {
        for (const [factorId, off] of Object.entries(missionCtx.officials)) {
          if (!off || typeof off !== 'object') continue;
          const offId = extractOfficialIdFromObj(off);
          const offName = extractOfficialNameFromObj(off);
          const role =
            normalizeTeamRole(off.factorTypeId !== undefined ? off.factorTypeId : factorId) ||
            normalizeTeamRole(off.role);
          if (offId && role && !missionCtxRolesById[offId]) {
            missionCtxRolesById[offId] = role;
          }
          if (offId && offName && role) {
            record(offId, offName, role, 'mission_ctx');
          } else if (offId || offName) {
            const reason = !offId ? 'no_id' : (!role ? 'role_unknown' : 'name_invalid');
            try {
              if (typeof logPeopleSave === 'function') {
                logPeopleSave({ role: role || factorId, id: offId, nameLen: sanitizeResolvedPersonName(offName).length, outcome: 'REJECTED', reason, src: 'mission_ctx' }, { dedupeMs: 15000 });
              }
            } catch (_) {}
          }
        }
      }

      // Active role hints per ID from pendingNameLookup / crewIdHints (used to prevent history from attaching a mismatched role)
      const pendingRolesById = {};
      const roleKeyPairs = [
        { key: 'driver', role: 'נהג' },
        { key: 'cmd', role: 'מפקד משימה' },
        { key: 'disp', role: 'מפקד משלח' }
      ];
      for (const rk of roleKeyPairs) {
        const rawPid = (appData.pendingNameLookup && appData.pendingNameLookup[rk.key]) || (typeof getCrewIdHint === 'function' ? getCrewIdHint(rk.key) : '');
        let pid = String(rawPid || '').replace(/\D/g, '');
        if (pid.length === 7 || pid.length === 8) pid = pid.padStart(9, '0');
        if (pid.length === 9 && !pendingRolesById[pid]) pendingRolesById[pid] = rk.role;
      }

      // 2. Secondary: SwipperContext submission history (driver / mission commander / dispatcher only)
      const swipperCtx = findSwipperContext();
      const hist = swipperCtx && swipperCtx.submissionHistory;
      if (hist && typeof hist === 'object') {
        const lists = [
          [hist.driverHistory, 'נהג'],
          [hist.missionCommanderHistory, 'מפקד משימה'],
          [hist.expeditionCommanderHistory, 'מפקד משלח']
        ];
        for (const [arr, role] of lists) {
          if (!Array.isArray(arr)) continue;
          for (const item of arr) {
            if (!item || typeof item !== 'object') continue;
            const itemId = extractOfficialIdFromObj(item);
            const itemName = extractOfficialNameFromObj(item);
            if (!itemId || !itemName) continue;
            const existing = (appData.people || []).find(p => p && String(p.id || '').replace(/\D/g, '') === itemId);
            if (existing && !isPlaceholderPersonName(existing)) continue;
            const activeRole = missionCtxRolesById[itemId] || pendingRolesById[itemId];
            const itemRole = existing
              ? (normalizeTeamRole(existing.role) || activeRole || role)
              : (activeRole || normalizeTeamRole(item.factorTypeId !== undefined ? item.factorTypeId : item.role) || role);
            record(itemId, itemName, itemRole, 'history');
          }
        }
      }

      // 2b. Placeholders / pending IDs whose ID appears in SmartBase's own missions response (data the app already received)
      const mNames = window.__SB_QF_MISSION_NAMES__;
      const mRoles = window.__SB_QF_MISSION_ROLES__;
      if (mNames && typeof mNames === 'object') {
        for (const p of (appData.people || [])) {
          if (!p || !p.id || !isPlaceholderPersonName(p)) continue;
          let pid = String(p.id).replace(/\D/g, '');
          if (pid.length === 7 || pid.length === 8) pid = pid.padStart(9, '0');
          if (mNames[pid]) {
            const resolvedRole = normalizeTeamRole(p.role) || (mRoles && mRoles[pid]) || p.role || 'צוות';
            record(pid, mNames[pid], resolvedRole, 'missions_list');
          }
        }
        for (const pr of roleKeyPairs) {
          const rawPid = (appData.pendingNameLookup && appData.pendingNameLookup[pr.key]) || (typeof getCrewIdHint === 'function' ? getCrewIdHint(pr.key) : '');
          let pid = String(rawPid || '').replace(/\D/g, '');
          if (pid.length === 7 || pid.length === 8) pid = pid.padStart(9, '0');
          if (pid.length === 9 && mNames[pid]) {
            record(pid, mNames[pid], pr.role, 'missions_list');
            try { delete crewIdHints[pr.key]; } catch (_) {}
          }
        }
      }

      // 3. Fallback: Step 2 role cards DOM (when missionCtx.officials is absent or lacks names)
      const domOfficials = isFirstWorkTicketPage() ? [] : extractStep2ResolvedOfficialsFromDom();
      for (const off of domOfficials) {
        record(off.id, off.name, off.role, 'step2_dom');
      }

      // 4. Fallback: Open ticket crew section ("צוות משימה") paired with pendingNameLookup / legacy placeholders
      const curTicketForCrew = (typeof getCurrentPendingTicketContext === 'function') ? getCurrentPendingTicketContext() : '';
      const isJustCreated = Boolean(curTicketForCrew && String(window.__SB_QF_LAST_CREATED_TICKET_ID__ || '') === String(curTicketForCrew));
      const isExcludedTicket = !isJustCreated && Boolean(curTicketForCrew && pairingExcludedTickets[curTicketForCrew]);
      const isExtOpen = typeof extState !== 'undefined' && Boolean(extState && extState.open);
      const isApRunning = typeof isAutopilotRunning !== 'undefined' && Boolean(isAutopilotRunning);
      const blockCrew = isExcludedTicket || (!forceCrew && isApRunning);
      const onTicketPage = isFirstWorkTicketPage();
      const detectedCrew = onTicketPage ? extractOpenTicketCrewNamesByRole() : {};
      if (onTicketPage || curTicketForCrew) {
        try {
          if (typeof logPeopleSave === 'function') {
            const diagCauses = [];
            if (isExcludedTicket) diagCauses.push('pairingExcludedTickets');
            if (!forceCrew && isApRunning) diagCauses.push('isAutopilotRunning');
            const diagConds = [
              `extState.open=${isExtOpen ? 1 : 0}`,
              `isAutopilotRunning=${isApRunning ? 1 : 0}`,
              `pairingExcludedTickets=${isExcludedTicket ? 1 : 0}`,
              `noPendingTicketCtx=${curTicketForCrew ? 0 : 1}`
            ].join(',');
            const crewSummary = [
              `driver:${detectedCrew['נהג'] ? 'len' + sanitizeResolvedPersonName(detectedCrew['נהג']).length : 'none'}`,
              `cmd:${detectedCrew['מפקד משימה'] ? 'len' + sanitizeResolvedPersonName(detectedCrew['מפקד משימה']).length : 'none'}`,
              `disp:${detectedCrew['מפקד משלח'] ? 'len' + sanitizeResolvedPersonName(detectedCrew['מפקד משלח']).length : 'none'}`
            ].join(',');
            logPeopleSave({
              role: 'unknown',
              id: '',
              nameLen: Object.keys(detectedCrew).length,
              outcome: blockCrew ? 'SKIPPED' : 'DIAG',
              reason: `blockCrew=${blockCrew}|cause=${diagCauses.length ? diagCauses.join('+') : 'none'}|${diagConds}|crew=${crewSummary}`,
              src: 'crew_diag'
            }, { dedupeMs: 15000 });
          }
        } catch (_) {}
      }
      const crewByRole = blockCrew ? {} : detectedCrew;
      const crewRoles = [
        { key: 'driver', role: 'נהג' },
        { key: 'disp', role: 'מפקד משלח' },
        { key: 'cmd', role: 'מפקד משימה' }
      ];
      for (const cr of crewRoles) {
        const crewName = crewByRole[cr.role];
        if (!crewName) continue;
        const pendingId = (appData.pendingNameLookup && appData.pendingNameLookup[cr.key]) || (typeof getCrewIdHint === 'function' ? getCrewIdHint(cr.key) : '');
        if (pendingId) {
          record(pendingId, crewName, cr.role, 'ticket_crew');
          try { delete crewIdHints[cr.key]; } catch (_) {}
          continue;
        }
        const legacyList = (appData.people || []).filter(
          p => p && isPlaceholderPersonName(p) && normalizeTeamRole(p.role) === cr.role
        );
        const legacyPlaceholder = legacyList.length === 1 ? legacyList[0] : null;   // several placeholders for one role: do not guess
        if (legacyPlaceholder && legacyPlaceholder.id) {
          record(legacyPlaceholder.id, crewName, cr.role, 'ticket_crew');
        } else {
          try {
            if (typeof logPeopleSave === 'function') {
              logPeopleSave({ role: cr.role, id: '', nameLen: sanitizeResolvedPersonName(crewName).length, outcome: 'SKIPPED', reason: 'no_id', src: 'ticket_crew' }, { dedupeMs: 15000 });
            }
          } catch (_) {}
        }
      }
    } catch (_) {}

    if (appData.pendingNameLookup && typeof appData.pendingNameLookup === 'object') {
      for (const k of Object.keys(appData.pendingNameLookup)) {
        const pid = String(appData.pendingNameLookup[k] || '').replace(/\D/g, '');
        const p = (appData.people || []).find(x => x && x.id === pid);
        if (p && !isPlaceholderPersonName(p)) {
          delete appData.pendingNameLookup[k];
          dirty = true;
          if (typeof extState !== 'undefined' && extState) {
            if (k === 'driver' && extState.driverPersonId === '__NEW__' && extState.driverCustomId === pid) {
              extState.driverPersonId = pid;
              extState.driverCustomId = '';
            } else if (k === 'cmd' && extState.cmdPersonId === '__NEW__' && extState.cmdCustomId === pid) {
              extState.cmdPersonId = pid;
              extState.cmdCustomId = '';
            } else if (k === 'disp' && extState.dispPersonId === '__NEW__' && extState.dispCustomId === pid) {
              extState.dispPersonId = pid;
              extState.dispCustomId = '';
            }
          }
        }
      }
    }

    if (dirty) {
      saveData();
    }
    if (learned.length > 0) {
      showToast(`✓ שם מלא נשמר אוטומטית: ${learned.join(', ')}`);
    }
    return learned;
  }

  // Exact visibility check tuned for React MUI v5 (never rejects closed MuiAutocomplete/MuiSelect with aria-expanded="false"!)
  function isVisible(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.closest('#sb-qf-host')) return false;
    if (el.closest('[aria-hidden="true"], [hidden]')) return false;

    const style = window.getComputedStyle(el);
    // Allow MUI's PrivateSwitchBase-input checkbox which has opacity:0 over a visible wrapper
    const isMuiSwitchInput = el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio');
    if (style.display === 'none' || style.visibility === 'hidden' || (!isMuiSwitchInput && parseFloat(style.opacity) === 0)) {
      return false;
    }

    const rect = el.getBoundingClientRect();
    if (rect.width <= 1 || rect.height <= 1) return false;

    // Always allow open MUI Popper / Popover / Modal / Dialog / Listbox options
    if (el.closest('.MuiPopper-root, .MuiPopover-root, .MuiModal-root, .MuiDialog-root, .MuiAutocomplete-popper, .cdk-overlay-container, [role="listbox"], [role="dialog"], [role="menu"]')) {
      return true;
    }

    if (rect.right <= 4 || rect.left >= window.innerWidth - 4) return false;

    let p = el.parentElement;
    while (p && p !== document.body && p !== document.documentElement) {
      const ps = window.getComputedStyle(p);
      if (ps.display === 'none' || ps.visibility === 'hidden' || parseFloat(ps.opacity) === 0) return false;
      if ((ps.overflowY === 'hidden' || ps.overflow === 'hidden') && p.getBoundingClientRect().height === 0) {
        return false;
      }
      if (ps.position === 'fixed') break;
      p = p.parentElement;
    }
    return true;
  }

  function hasVisibleText(phrase) {
    const nodes = document.querySelectorAll('*');
    for (let i = 0; i < nodes.length; i++) {
      const el = nodes[i];
      if (el.children.length === 0 && el.textContent && el.textContent.trim().includes(phrase)) {
        if (isVisible(el)) return true;
      }
    }
    return false;
  }

  function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  function highlightPageEl(el) {
    if (!el || !el.style) return;
    const prevOutline = el.style.outline;
    const prevBg = el.style.backgroundColor;
    el.style.outline = '2px solid #22c55e';
    el.style.backgroundColor = 'rgba(34, 197, 94, 0.22)';
    setTimeout(() => {
      el.style.outline = prevOutline;
      el.style.backgroundColor = prevBg;
    }, 1050);
  }

  function robustClick(el) {
    if (!el) return;
    try { el.scrollIntoView({ behavior: 'instant', block: 'center' }); } catch (_) {}
    const opts = { bubbles: true, cancelable: true, view: window, button: 0 };
    try { el.dispatchEvent(new PointerEvent('pointerdown', opts)); } catch (_) {}
    try { el.dispatchEvent(new MouseEvent('mousedown', opts)); } catch (_) {}
    try { el.dispatchEvent(new PointerEvent('pointerup', opts)); } catch (_) {}
    try { el.dispatchEvent(new MouseEvent('mouseup', opts)); } catch (_) {}
    try { el.click(); } catch (_) {}
  }

  // Canonical React 17/18 + Native input setter (resets React's internal _valueTracker so onChange ALWAYS fires!)
  function setNativeInputValue(el, value) {
    if (!el) return false;
    const strVal = String(value ?? '');
    el.focus();
    try { el.dispatchEvent(new FocusEvent('focusin', { bubbles: true })); } catch (_) {}

    if (el.tagName === 'SELECT') {
      const opts = Array.from(el.options);
      const match = opts.find(o => o.value === strVal || o.text.trim() === strVal || o.text.includes(strVal));
      const prev = el.value;
      el.value = match ? match.value : strVal;
      if (el._valueTracker) el._valueTracker.setValue(prev);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      highlightPageEl(el);
      return true;
    }

    const prevVal = el.value;
    const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(el, strVal);
    else el.value = strVal;

    if (el._valueTracker) {
      try { el._valueTracker.setValue(prevVal); } catch (_) {}
    }

    try {
      el.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertText', data: strVal }));
    } catch (_) {
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    el.dispatchEvent(new Event('change', { bubbles: true }));
    highlightPageEl(el);
    return true;
  }

  function findVisibleOptionInDocument(targetText, excludeEl) {
    const cleanTarget = String(targetText || '').trim();
    if (!cleanTarget) return null;

    const isExcluded = (el) => excludeEl && (el === excludeEl || excludeEl.contains(el) || el.contains(excludeEl));

    // 1. React MUI Autocomplete & MuiSelect MenuItems first!
    const prioritySelectors = [
      '.MuiAutocomplete-option',
      '.MuiAutocomplete-listbox li',
      '.MuiMenuItem-root',
      '[role="listbox"] [role="option"]',
      '[role="option"]',
      '.cdk-overlay-container mat-option',
      'ul li'
    ].join(', ');

    const priorityNodes = Array.from(document.querySelectorAll(prioritySelectors))
      .filter(el => isVisible(el) && !isExcluded(el));

    let match = priorityNodes.find(el => el.textContent.trim() === cleanTarget);
    if (match) return match;
    match = priorityNodes.find(el => el.textContent.trim().includes(cleanTarget));
    if (match) return match;
    match = priorityNodes.find(el => cleanTarget.includes(el.textContent.trim()) && el.textContent.trim().length >= 2);
    if (match) return match;

    // 2. Generic leaf fallback
    const genericNodes = Array.from(document.querySelectorAll('li, button, a, p, span, div'))
      .filter(el => {
        if (!isVisible(el) || isExcluded(el)) return false;
        if (el.children.length > 2) return false;
        return el.textContent.trim() === cleanTarget;
      });

    if (genericNodes.length > 0) {
      const inOverlay = genericNodes.find(el =>
        el.closest('.MuiPopper-root, .MuiPopover-root, .MuiModal-root, [role="listbox"], [role="dialog"], [role="menu"], ul')
      );
      return inOverlay || genericNodes[genericNodes.length - 1];
    }
    return null;
  }

  // Dedicated React MUI Autocomplete + MuiSelect filler (used for מוצא, עצירה שנוספה, יעד, #vehicle-num, and #targetId!)
  async function fillSmartDropdownOrInput(el, targetText) {
    if (!el || !targetText) return false;
    const cleanTarget = String(targetText).trim();

    // Unwrap if caller passed an outer MUI Autocomplete/FormControl wrapper instead of the inner <input>
    if (el.tagName !== 'INPUT' && el.tagName !== 'SELECT' && el.tagName !== 'TEXTAREA' && !el.classList.contains('MuiSelect-select')) {
      const inner = el.querySelector('input:not([type="hidden"]):not(.MuiSelect-nativeInput)');
      if (inner) el = inner;
    }

    if (el.tagName === 'SELECT') {
      return setNativeInputValue(el, cleanTarget);
    }

    const isTextInput = (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') && !el.readOnly;
    if (isTextInput) {
      // 1. Focus & open MUI Autocomplete popper FIRST (before typing so clicking Open never resets our typed text!)
      robustClick(el);
      await delay(120);

      const inputRoot = el.closest('.MuiInputBase-root, .MuiAutocomplete-root, .MuiFormControl-root') || el.parentElement;
      const openBtn = inputRoot && inputRoot.querySelector('button[aria-label="Open"], .MuiAutocomplete-popupIndicator');
      if (openBtn && !document.querySelector('.MuiAutocomplete-listbox, [role="listbox"]')) {
        robustClick(openBtn);
        await delay(160);
      }

      // 2. Type search query via React _valueTracker setter so MUI filters the open listbox
      setNativeInputValue(el, cleanTarget);

      // 3. Poll up to 2.4s for MUI Autocomplete options and click the matching <li role="option">
      for (let i = 0; i < 15; i++) {
        await delay(150);
        const opt = findVisibleOptionInDocument(cleanTarget, el);
        if (opt) {
          robustClick(opt);
          await delay(200);
          highlightPageEl(el);
          return true;
        }
      }

      // Fallback: ArrowDown + Enter if MUI rendered virtualized options
      el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowDown', keyCode: 40 }));
      await delay(100);
      el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter', keyCode: 13 }));
      return true;
    }

    // React MUI <Select> (.MuiSelect-select, e.g. #targetId "תפקיד") opens on mousedown(button:0)
    robustClick(el);
    for (let i = 0; i < 12; i++) {
      await delay(150);
      const opt = findVisibleOptionInDocument(cleanTarget, el);
      if (opt) {
        robustClick(opt);
        await delay(200);
        highlightPageEl(el);
        return true;
      }
    }
    return false;
  }

  // Dedicated Handler for "הוספת עצירה" -> "עצירה שנוספה" on real SmartBase Step 1
  async function addAndFillStopOnStep1(stopText) {
    const cleanStop = String(stopText || '').trim();
    if (!cleanStop) return false;

    const demoStopInput = document.querySelector('#input-stop');
    const demoToggleBtn = document.querySelector('#btn-toggle-stop');
    if (demoStopInput && demoToggleBtn) {
      if (!isVisible(demoStopInput)) {
        robustClick(demoToggleBtn);
        await delay(180);
      }
      setNativeInputValue(demoStopInput, cleanStop);
      return true;
    }

    const findStopInputNow = () => {
      const inputs = Array.from(document.querySelectorAll('input[type="text"]:not([readonly]):not(.MuiSelect-nativeInput)')).filter(isVisible);
      return inputs.find(el => {
        const lbl = getAccessibleLabel(el);
        return lbl.includes('עצירה שנוספה') || lbl.includes('עצירה');
      }) || null;
    };

    let stopInput = findStopInputNow();

    if (!stopInput) {
      // Click ONLY the exact text element "הוספת עצירה" (never the '+' icon!)
      const exactTextEls = Array.from(document.querySelectorAll('*'))
        .filter(el => {
          if (!isVisible(el)) return false;
          if (el.tagName === 'SVG' || el.tagName === 'PATH' || el.tagName === 'BUTTON') return false;
          return el.textContent.trim() === 'הוספת עצירה';
        });

      exactTextEls.sort((a, b) => a.querySelectorAll('*').length - b.querySelectorAll('*').length);

      const targets = [];
      if (exactTextEls.length > 0) {
        targets.push(exactTextEls[0]);
        if (exactTextEls[0].parentElement) targets.push(exactTextEls[0].parentElement);
      }

      for (const target of targets) {
        robustClick(target);
        stopInput = await waitForCondition(findStopInputNow, 1600, 120);
        if (stopInput) break;
      }
    }

    if (!stopInput && appData.customSelectors && appData.customSelectors.stop) {
      const calStop = document.querySelector(appData.customSelectors.stop);
      if (calStop && isVisible(calStop)) stopInput = calStop;
    }

    if (stopInput) {
      await fillSmartDropdownOrInput(stopInput, cleanStop);
      return true;
    }
    return false;
  }

  // Dedicated Bulletproof Handler for "מהי מטרת הנסיעה?" read-only dropdown on real SmartBase
  async function selectPurposeOnStep1(targetPurpose) {
    const cleanPurpose = String(targetPurpose || '').trim();
    if (!cleanPurpose) return false;

    // Demo page / native select shortcut
    const demoSel = document.querySelector('#input-purpose');
    if (demoSel) {
      return setNativeInputValue(demoSel, cleanPurpose);
    }

    // Calibrated selector shortcut
    if (appData.customSelectors && appData.customSelectors.purpose) {
      const calEl = document.querySelector(appData.customSelectors.purpose);
      if (calEl && isVisible(calEl)) {
        return await fillSmartDropdownOrInput(calEl, cleanPurpose, calEl.closest('mat-card, section, div'));
      }
    }

    // Direct match on SmartBase's exact MUI Select (#targetId / .MuiSelect-select)
    const directMuiSelect = Array.from(document.querySelectorAll('#targetId, .MuiSelect-select')).find(isVisible);
    if (directMuiSelect) {
      if ((directMuiSelect.textContent || '').trim() === cleanPurpose) {
        highlightPageEl(directMuiSelect);
        return true;
      }
      return await fillSmartDropdownOrInput(directMuiSelect, cleanPurpose);
    }

    // Locate the "מהי מטרת הנסיעה" card container
    const purposeCard = findCardContainerFlexible('מהי מטרת הנסיעה');
    if (!purposeCard) return false;

    // 1. Check for standard select/mat-select/combobox inside the card
    let trigger = purposeCard.querySelector('select, mat-select, .mat-mdc-select, [role="combobox"], [role="listbox"], ng-select, p-dropdown, ion-select, input');

    // 2. If it's a custom clickable div showing the currently selected purpose (e.g. "תפקיד") + arrow icon
    if (!trigger || !isVisible(trigger)) {
      const candidates = Array.from(purposeCard.querySelectorAll('button, [role="button"], .mat-form-field-infix, .mat-mdc-form-field-infix, mat-form-field, div, span, p'))
        .filter(el => {
          if (!isVisible(el)) return false;
          const t = el.textContent.trim();
          if (!t || t.includes('מהי מטרת הנסיעה')) return false;
          return TRIP_PURPOSES.some(p => t === p || t.includes(p));
        });

      // Prefer the deepest element that matches a trip purpose, or its clickable wrapper
      candidates.sort((a, b) => a.textContent.trim().length - b.textContent.trim().length);
      if (candidates.length > 0) {
        trigger = candidates[0];
      }
    }

    if (!trigger) {
      // Fallback: any clickable area below the heading in purposeCard (e.g. the SVG chevron arrow)
      const arrow = purposeCard.querySelector('svg, mat-icon, i');
      trigger = (arrow && arrow.parentElement) || purposeCard;
    }

    // If the currently displayed value ALREADY equals cleanPurpose, highlight and succeed immediately!
    const currentText = (trigger.value || trigger.textContent || '').trim();
    if (currentText === cleanPurpose) {
      highlightPageEl(trigger);
      return true;
    }

    // Try clicking the trigger; if list doesn't open, also try clicking its clickable wrapper & chevron arrow
    const triggerAttempts = [trigger];
    if (trigger.parentElement && trigger.parentElement !== purposeCard) {
      triggerAttempts.push(trigger.parentElement);
    }
    const chevron = purposeCard.querySelector('svg, mat-icon');
    if (chevron && !triggerAttempts.includes(chevron)) {
      triggerAttempts.push(chevron.parentElement || chevron);
    }

    for (const attemptEl of triggerAttempts) {
      const ok = await fillSmartDropdownOrInput(attemptEl, cleanPurpose);
      if (ok) {
        highlightPageEl(purposeCard);
        return true;
      }
    }
    return false;
  }

  function getAccessibleLabel(el) {
    const parts = [];
    ['aria-label', 'placeholder', 'name', 'formcontrolname', 'id'].forEach(attr => {
      const v = el.getAttribute(attr);
      if (v) parts.push(v);
    });
    if (el.id) {
      const lbl = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (lbl) parts.push(lbl.textContent);
    }
    const matField = el.closest('.MuiFormControl-root, .MuiInputBase-root, mat-form-field, .mat-mdc-form-field, .mat-form-field, label');
    if (matField) parts.push(matField.textContent);
    else if (el.parentElement) {
      const sib = el.parentElement.querySelector('label, span, h3, h4');
      if (sib && sib !== el) parts.push(sib.textContent);
    }
    return parts.join(' ').replace(/\s+/g, ' ').trim();
  }

  function findButtonByText(textVariants, root = document) {
    const list = Array.isArray(textVariants) ? textVariants : [textVariants];
    const buttons = Array.from(root.querySelectorAll('button, [role="button"], a.btn, input[type="button"], input[type="submit"], .mat-mdc-button, .mat-button'))
      .filter(isVisible);

    for (const txt of list) {
      const exact = buttons.find(b => b.textContent.trim() === txt);
      if (exact) return exact;
    }
    for (const txt of list) {
      const partial = buttons.find(b => b.textContent.trim().includes(txt));
      if (partial) return partial;
    }
    const clickables = Array.from(root.querySelectorAll('div, span, p, label'))
      .filter(el => el.children.length <= 2 && isVisible(el));
    for (const txt of list) {
      const match = clickables.find(el => el.textContent.trim() === txt);
      if (match) return match;
    }
    return null;
  }

  // Flexible card finder that also works for cards with custom non-<input> dropdowns (like "מהי מטרת הנסיעה?")
  function findCardContainerFlexible(headingText) {
    if (!headingText) return null;
    const nodes = Array.from(document.querySelectorAll('h1, h2, h3, h4, h5, p, span, div, label, mat-card-title'))
      .filter(el => el.children.length === 0 && isVisible(el) && el.textContent.trim().includes(headingText));

    for (const heading of nodes) {
      let cur = heading.parentElement;
      for (let depth = 0; cur && depth < 6; depth++) {
        const rect = cur.getBoundingClientRect();
        const hasBody = cur.textContent.trim().length > heading.textContent.trim().length + 2 ||
          cur.querySelector('input, select, mat-select, [role="combobox"], button, svg');
        if (hasBody && rect.height >= 75 && rect.height < window.innerHeight * 0.85) {
          return cur;
        }
        cur = cur.parentElement;
      }
    }
    return null;
  }

  function findCardContainer(headingText) {
    if (!headingText) return null;
    const nodes = Array.from(document.querySelectorAll('h1, h2, h3, h4, h5, p, span, div, label, mat-card-title'))
      .filter(el => el.children.length === 0 && isVisible(el) && el.textContent.trim().includes(headingText));

    for (const heading of nodes) {
      let cur = heading.parentElement;
      for (let depth = 0; cur && depth < 6; depth++) {
        const hasInteractive = cur.querySelector('input, select, mat-select, [role="combobox"], button');
        if (hasInteractive && cur.getBoundingClientRect().height < window.innerHeight * 0.85) {
          return cur;
        }
        cur = cur.parentElement;
      }
    }
    return findCardContainerFlexible(headingText);
  }

  function findField(key) {
    const customSel = appData.customSelectors && appData.customSelectors[key];
    if (customSel) {
      try {
        const el = document.querySelector(customSel);
        if (el && !el.closest('#sb-qf-host')) return el;
      } catch (_) {}
    }

    const knownIds = {
      origin: '#input-origin',
      addStopBtn: '#btn-toggle-stop',
      stop: '#input-stop',
      dest: '#input-dest',
      purpose: '#input-purpose',
      nextStep1Btn: '#btn-next-to-step2',
      plate: '#vehicle-num, #input-vehicle-plate',
      driverId: 'input[name="id"][id="1"], [id="id 1"], #input-driver-id',
      cmdId: 'input[name="id"][id="3"], [id="id 3"], #input-cmd-id',
      dispId: 'input[name="id"][id="2"], [id="id 2"], #input-disp-id',
      nextStep2Btn: '#btn-next-to-step3',
      ackCheckbox: '#checkbox-ack-guidelines',
      odometer: '.MuiDialog-root input:not([type="hidden"]):not([type="checkbox"]), [role="dialog"] input:not([type="hidden"]):not([type="checkbox"]), #input-odometer'
    };
    if (knownIds[key]) {
      const el = Array.from(document.querySelectorAll(knownIds[key])).find(isVisible);
      if (el) return el;
    }

    // Exact SmartBase MUI continue button shortcut for active visible step
    if (key === 'nextStep1Btn' || key === 'nextStep2Btn') {
      const muiNext = Array.from(document.querySelectorAll('button[aria-label="continue"]')).find(isVisible);
      if (muiNext) return muiNext;
    }

    const def = FIELD_DEFS.find(f => f.key === key);
    if (!def) return null;

    const scopeRoot = (def.card && findCardContainer(def.card)) || document;

    if (def.isButton) {
      return findButtonByText(def.hints, scopeRoot) || findButtonByText(def.hints, document);
    }

    if (key === 'ackCheckbox') {
      const cbs = Array.from(document.querySelectorAll('input[type="checkbox"], mat-checkbox, [role="checkbox"]'))
        .filter(el => !el.closest('#sb-qf-host'));
      return cbs.find(cb => def.hints.some(h => getAccessibleLabel(cb).includes(h))) || cbs.find(isVisible) || null;
    }

    // Exact SmartBase MUI Step 1 route inputs by their real label ("מוצא", "עצירה שנוספה", "יעד")
    if (key === 'origin' || key === 'stop' || key === 'dest') {
      const textInputs = Array.from(document.querySelectorAll('input[type="text"]:not([readonly]):not(.MuiSelect-nativeInput)')).filter(isVisible);
      if (key === 'origin') {
        const m = textInputs.find(el => getAccessibleLabel(el).includes('מוצא'));
        if (m) return m;
      } else if (key === 'stop') {
        const m = textInputs.find(el => getAccessibleLabel(el).includes('עצירה'));
        if (m) return m;
      } else if (key === 'dest') {
        const m = textInputs.find(el => getAccessibleLabel(el).includes('יעד'));
        if (m) return m;
      }
    }

    // Never include [role="combobox"] or .MuiSelect-nativeInput or tel inputs when searching for text/ID inputs!
    const inputSelector = 'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="tel"]):not([readonly]):not(.MuiSelect-nativeInput), select, textarea, .MuiSelect-select';

    if (scopeRoot !== document) {
      const cardInputs = Array.from(scopeRoot.querySelectorAll(inputSelector)).filter(isVisible);
      for (const hint of def.hints) {
        const found = cardInputs.find(el => getAccessibleLabel(el).toLowerCase().includes(hint.toLowerCase()));
        if (found) return found;
      }
      if (cardInputs.length === 1) return cardInputs[0];
      if (key === 'origin' && cardInputs.length >= 2) return cardInputs[0];
      if (key === 'dest' && cardInputs.length >= 2) return cardInputs[cardInputs.length - 1];
      if (key === 'dispId' && cardInputs.length >= 1) return cardInputs[0];
    }

    const allInputs = Array.from(document.querySelectorAll(inputSelector)).filter(isVisible);
    for (const hint of def.hints) {
      const found = allInputs.find(el => getAccessibleLabel(el).toLowerCase().includes(hint.toLowerCase()));
      if (found) return found;
    }
    return null;
  }

  function waitForCondition(predicateFn, timeoutMs = 3500, intervalMs = 150) {
    return new Promise(resolve => {
      const start = Date.now();
      const check = () => {
        try {
          const res = predicateFn();
          if (res) { resolve(res); return; }
        } catch (_) {}
        if (window.__SB_QF_AP_ABORT__ || Date.now() - start >= timeoutMs) { resolve(null); return; }
        setTimeout(check, intervalMs);
      };
      check();
    });
  }

  async function waitForOverlayToClose(timeoutMs = 700) {
    await waitForCondition(() => {
      const pop = document.querySelector('.MuiAutocomplete-listbox, .MuiMenu-list, .cdk-overlay-backdrop');
      return !pop || !isVisible(pop);
    }, timeoutMs, 80);
    await delay(120);
  }

  // Scroll down & wait until SmartBase's on-screen "המשך" button is visible and enabled, then click it
  async function clickEnabledNextButton(fieldKey, timeoutMs = 2800) {
    try { window.scrollTo(0, document.body.scrollHeight); } catch (_) {}
    const btn = await waitForCondition(() => {
      const el = findField(fieldKey);
      if (!el || !isVisible(el)) return null;
      const style = window.getComputedStyle(el);
      const disabled =
        el.disabled ||
        el.getAttribute('aria-disabled') === 'true' ||
        el.classList.contains('mat-button-disabled') ||
        style.pointerEvents === 'none';
      return disabled ? null : el;
    }, timeoutMs, 150);
    if (btn) {
      try { btn.scrollIntoView({ behavior: 'instant', block: 'center' }); } catch (_) {}
      await delay(140);
      robustClick(btn);
      return true;
    }
    return false;
  }

  // Auto-open "מילוי כרטיס עבודה" directly from SmartBase Home ("עדכונים") screen!
  async function ensureOnWorkTicketStep1() {
    if (detectCurrentPageStep() === 1) return true;

    // 1. Direct Hash-Router jump on real SmartBase (#/home/requests -> #/new/drivingTask)
    const isRealSmartBase =
      location.hostname.includes('smartbase') ||
      location.hash.startsWith('#/');
    if (isRealSmartBase && !location.hash.includes('/new/drivingTask')) {
      window.location.hash = '#/new/drivingTask';
      const jumped = await waitForCondition(() => detectCurrentPageStep() === 1 || Boolean(findMissionContext()), 4500, 120);
      if (jumped) {
        await delay(250);
        return true;
      }
    }

    const findTicketRow = () => {
      const exactNodes = Array.from(document.querySelectorAll('*'))
        .filter(el => isVisible(el) && el.children.length <= 2 && el.textContent.trim() === 'מילוי כרטיס עבודה');
      if (exactNodes.length === 0) return null;
      exactNodes.sort((a, b) => a.querySelectorAll('*').length - b.querySelectorAll('*').length);
      return exactNodes[0];
    };

    // 2. Fallback: "+ פעולה חדשה" -> "מילוי כרטיס עבודה" bottom sheet
    let ticketTextNode = findTicketRow();
    if (!ticketTextNode) {
      const newActionBtn = findButtonByText(['פעולה חדשה', '+ פעולה חדשה']);
      if (newActionBtn) {
        robustClick(newActionBtn);
      } else {
        const exact = Array.from(document.querySelectorAll('*')).find(el => isVisible(el) && el.children.length <= 2 && el.textContent.trim().includes('פעולה חדשה'));
        if (exact) robustClick(exact);
      }
      ticketTextNode = await waitForCondition(findTicketRow, 2800, 140);
      if (ticketTextNode) await delay(420);
    }

    if (ticketTextNode) {
      const rowEl = ticketTextNode.closest('button, a, li, mat-list-item, ion-item, [role="button"], [role="listitem"]') ||
        (ticketTextNode.parentElement && ticketTextNode.parentElement.getBoundingClientRect().height < 110 ? ticketTextNode.parentElement : null);

      robustClick(rowEl || ticketTextNode);
      let arrived = await waitForCondition(() => detectCurrentPageStep() === 1, 3200, 150);
      if (!arrived && rowEl) {
        robustClick(ticketTextNode);
        arrived = await waitForCondition(() => detectCurrentPageStep() === 1, 4500, 150);
      }
      if (arrived) {
        await delay(300);
        return true;
      }
    }
    return detectCurrentPageStep() === 1;
  }

  // Checks React Swipper's live viewIndex (0 -> 1, 1 -> 2, 2 -> 3) first, then visible headings
  function detectCurrentPageStep() {
    if (hasVisibleText('חתימה דיגיטלית')) return 3;
    const missionCtx = findMissionContext();
    const swipperCtx = findSwipperContext();
    if (missionCtx && swipperCtx && typeof swipperCtx.viewIndex === 'number') {
      if (swipperCtx.viewIndex >= 0 && swipperCtx.viewIndex <= 2) {
        return swipperCtx.viewIndex + 1;
      }
    }
    if (location.hash && location.hash.startsWith('#/sign')) return 3;
    if (hasVisibleText('אישור וחתימה') || hasVisibleText('קראתי והבנתי את ההנחיות') || hasVisibleText('נהג ומפקד משימה באחריותך') || hasVisibleText('נהג ומפקד משימה')) return 3;
    try { window.scrollTo(0, 0); } catch (_) {}
    if (hasVisibleText('תכנון הנסיעה') || hasVisibleText('לאן נוסעים?')) return 1;
    if (hasVisibleText('שיבוץ רכב וצוות') || hasVisibleText('בחירת מפקד משלח')) return 2;
    return 0;
  }

  function buildUniqueSelector(el) {
    if (!el || el.nodeType !== 1) return '';
    if (el.id) return `#${CSS.escape(el.id)}`;
    for (const attr of ['formcontrolname', 'name', 'data-testid']) {
      const val = el.getAttribute(attr);
      if (val) {
        const sel = `${el.tagName.toLowerCase()}[${attr}="${CSS.escape(val)}"]`;
        if (document.querySelectorAll(sel).length === 1) return sel;
      }
    }
    const path = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && cur !== document.body && path.length < 5) {
      let part = cur.tagName.toLowerCase();
      const parent = cur.parentElement;
      if (parent) {
        const siblings = Array.from(parent.children).filter(c => c.tagName === cur.tagName);
        if (siblings.length > 1) part += `:nth-of-type(${siblings.indexOf(cur) + 1})`;
      }
      path.unshift(part);
      cur = parent;
    }
    return path.join(' > ');
  }

  function registerPersonIdForAutoName(idVal, roleKey, roleLabel) {
    const cleanId = String(idVal || '').replace(/\D/g, '');
    const canonicalRole = normalizeTeamRole(roleLabel || roleKey);
    if (cleanId.length !== 9 || cleanId === appData.myId || !canonicalRole) return;

    if (!appData.pendingNameLookup || typeof appData.pendingNameLookup !== 'object') {
      appData.pendingNameLookup = {};
    }
    appData.pendingNameLookup[roleKey] = cleanId;
    if (typeof getCurrentPendingTicketContext === 'function') {
      pendingLookupTicketContext = getCurrentPendingTicketContext();
      // A ticket that is already open while the ID is typed is an OLDER ticket: its crew must never be paired with this ID.
      if (pendingLookupTicketContext) { try { pairingExcludedTickets[pendingLookupTicketContext] = true; } catch (_) {} }
    }
    try {
      if (typeof logPeopleSave === 'function') {
        logPeopleSave({ role: canonicalRole, id: cleanId, nameLen: 0, outcome: 'SKIPPED', reason: 'lookup_pending', src: 'register' }, { dedupeMs: 5000 });
      }
    } catch (_) {}
    saveData();
  }

  function clearPendingNameLookupForRole(roleKey) {
    try { delete crewIdHints[roleKey]; } catch (_) {}
    if (appData.pendingNameLookup && appData.pendingNameLookup[roleKey]) {
      delete appData.pendingNameLookup[roleKey];
      saveData();
    }
  }

  // Automatically pulls real Hebrew names from an open SmartBase work ticket (bottom crew section)
  // and updates last odometer & recent vehicle from "פרטי הרכב".
  function scrapeOpenTicketNamesAndOdometer() {
    if (!isFirstWorkTicketPage()) return;
    const bodyText = document.body ? document.body.innerText : '';

    // Crew name resolution is handled cleanly by learnNamesFromSmartBaseState() (saves ONLY id + name + role)
    learnNamesFromSmartBaseState();

    // Bonus: auto-update last odometer & recent vehicle from "פרטי הרכב" (e.g. "מספר רכב צ- 727198", "ק"מ סופי 32397")
    const plateMatch = bodyText.match(/מספר רכב\s*צ?-?\s*(\d{4,9})/);
    const odoMatch = bodyText.match(/ק"מ סופי\s*(\d{2,7})/) || bodyText.match(/ק"מ התחלתי\s*(\d{2,7})/);
    if (plateMatch && odoMatch) {
      const p = plateMatch[1];
      const o = odoMatch[1];
      if (!appData.lastOdometers) appData.lastOdometers = {};
      if (appData.lastOdometers[p] !== o) {
        appData.lastOdometers[p] = o;
        recordVehicleUsage(p);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 4. Shadow DOM UI — Focused Dark Mode (Default) + Light Toggle, High Contrast
  // ---------------------------------------------------------------------------
  const host = document.createElement('div');
  host.id = 'sb-qf-host';
  host.style.cssText = 'position:fixed;z-index:2147483647;top:0;left:0;width:0;height:0;direction:rtl;';
  document.documentElement.appendChild(host);

  const shadow = host.attachShadow({ mode: 'open' });

  shadow.innerHTML = `
    <style>
      * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif; -webkit-tap-highlight-color: transparent; }

      :host {
        direction: rtl;
        /* Dark Focus Mode (default) — crisp contrast, zero glare, rapid scanning */
        --bg-sheet: #0b101d;
        --bg-header: #060912;
        --bg-card: #131b2e;
        --bg-card-accent: #161f38;
        --bg-input: #0a0f1c;
        --bg-subtle: #1c2640;
        --border: #263250;
        --border-accent: #4c43c7;
        --text: #f8fafc;
        --text-muted: #94a3b8;
        --primary: #6c5ce7;
        --primary-hover: #5b4ce6;
        --emerald: #10b981;
        --emerald-bg: rgba(16, 185, 129, 0.14);
        --emerald-border: #34d399;
        --danger: #fb7185;
      }

      .theme-light {
        --bg-sheet: #ffffff;
        --bg-header: #0f172a;
        --bg-card: #f8fafc;
        --bg-card-accent: #eef2ff;
        --bg-input: #ffffff;
        --bg-subtle: #f1f5f9;
        --border: #cbd5e1;
        --border-accent: #a5b4fc;
        --text: #0f172a;
        --text-muted: #475569;
        --primary: #5b4ce6;
        --primary-hover: #4637cc;
        --emerald: #059669;
        --emerald-bg: #ecfdf5;
        --emerald-border: #34d399;
        --danger: #e11d48;
      }

      /* One compact bubble docked on a screen edge (default left, ~35% height). Tap = vertical panel. */
      .qf-dock {
        position: fixed;
        left: 0;
        top: 35vh;
        z-index: 2147483646;
        display: block;
        width: 0;
        height: 0;
        pointer-events: none;
      }
      .qf-dock > * { pointer-events: auto; }
      .qf-dock.side-r { left: auto; right: 0; }
      .quickfill-fab {
        position: absolute;
        top: 0;
        left: 0;
        width: 38px;
        height: 44px;
        padding: 0;
        border: 1.5px solid rgba(129, 140, 248, 0.8);
        border-left: none;
        border-radius: 0 22px 22px 0;
        background: rgba(30, 27, 75, 0.62);
        color: #ffffff;
        font-size: 18px;
        line-height: 1;
        box-shadow: 0 3px 10px rgba(15, 23, 42, 0.3);
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
        touch-action: none;
        user-select: none;
        -webkit-user-select: none;
      }
      .qf-dock.side-r .quickfill-fab {
        left: auto;
        right: 0;
        border-left: 1.5px solid rgba(129, 140, 248, 0.8);
        border-right: none;
        border-radius: 22px 0 0 22px;
      }
      .qf-dock.has-actions .quickfill-fab::after {
        content: '';
        position: absolute;
        top: 4px;
        right: 5px;
        width: 9px;
        height: 9px;
        border-radius: 50%;
        background: #34d399;
        border: 1px solid #0f172a;
      }
      .qf-dock.side-r .quickfill-fab::after { right: auto; left: 5px; }
      .quickfill-fab:active { opacity: 0.9; }
      .qf-panel {
        display: none;
        position: absolute;
        top: 0;
        left: 44px;
        width: 210px;
        max-width: calc(100vw - 60px);
        flex-direction: column;
        gap: 7px;
        background: rgba(11, 16, 29, 0.95);
        color: #f8fafc;
        border: 1.5px solid #4c43c7;
        border-radius: 16px;
        padding: 9px;
        box-shadow: 0 10px 26px rgba(2, 6, 23, 0.5);
        backdrop-filter: blur(8px);
      }
      .qf-dock.side-r .qf-panel { left: auto; right: 44px; }
      .qf-dock.open .qf-panel { display: flex; }
      .qf-alert { display: none; flex-direction: column; gap: 6px; background: #7f1d1d; border: 1px solid #f87171; border-radius: 12px; padding: 8px 9px; font-size: 12px; font-weight: 800; line-height: 1.35; color: #fff; }
      .qf-alert.show { display: flex; }
      .qf-alert .hud-actions { display: flex; flex-direction: row; gap: 6px; }
      .qf-dock.has-alert .quickfill-fab::after { content: ''; position: absolute; top: 4px; right: 5px; width: 10px; height: 10px; border-radius: 50%; background: #ef4444; border: 1px solid #fff; }
      .qf-dock.side-r.has-alert .quickfill-fab::after { right: auto; left: 5px; }
      .qf-panel .hud-btn { width: 100%; text-align: center; white-space: normal; }

      .drawer-overlay {
        display: none;
        position: fixed;
        inset: 0;
        z-index: 2147483647;
        background: rgba(2, 6, 23, 0.78);
        backdrop-filter: blur(5px);
        align-items: flex-end;
        justify-content: center;
      }
      .drawer-overlay.open { display: flex; }

      .sheet {
        background: var(--bg-sheet);
        color: var(--text);
        width: 100%;
        max-width: 460px;
        max-height: 90vh;
        border-radius: 26px 26px 0 0;
        border-top: 1px solid var(--border);
        box-shadow: 0 -14px 48px rgba(0, 0, 0, 0.55);
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }
      @media (min-width: 640px) {
        .drawer-overlay { align-items: center; padding: 16px; }
        .sheet { border-radius: 26px; border: 1px solid var(--border); }
      }

      .sheet-header {
        padding: 14px 16px;
        background: var(--bg-header);
        color: #ffffff;
        display: flex;
        align-items: center;
        justify-content: space-between;
        border-bottom: 1px solid rgba(255,255,255,0.08);
      }
      .sheet-title-wrap { display: flex; align-items: center; gap: 9px; }
      .sheet-title { font-size: 15px; font-weight: 900; margin: 0; letter-spacing: -0.01em; }
      .sheet-sub { font-size: 12px; color: #a5b4fc; margin: 2px 0 0; font-weight: 600; }
      .header-actions { display: flex; align-items: center; gap: 8px; }
      .icon-btn {
        width: 36px; height: 36px; border-radius: 9999px; border: 1px solid rgba(255,255,255,0.14);
        background: rgba(255, 255, 255, 0.08); color: #ffffff;
        font-size: 15px; font-weight: 700; cursor: pointer;
        display: inline-flex; align-items: center; justify-content: center;
      }

      .tabs {
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        background: var(--bg-subtle);
        padding: 4px;
        margin: 12px 14px 6px;
        border-radius: 14px;
        gap: 4px;
      }
      .tab-btn {
        border: none;
        background: transparent;
        padding: 9px 4px;
        border-radius: 10px;
        font-size: 12px;
        font-weight: 800;
        color: var(--text-muted);
        cursor: pointer;
        transition: all .15s;
        white-space: nowrap;
      }
      .tab-btn.active {
        background: var(--primary);
        color: #ffffff;
        box-shadow: 0 3px 10px rgba(91, 76, 230, 0.35);
      }

      .step-bar {
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        gap: 6px;
        padding: 4px 14px 4px;
      }
      .step-chip {
        border: 1px solid var(--border);
        background: var(--bg-card);
        color: var(--text-muted);
        border-radius: 11px;
        padding: 8px 4px;
        font-size: 12px;
        font-weight: 800;
        cursor: pointer;
      }
      .step-chip.active {
        background: rgba(108, 92, 231, 0.22);
        border-color: var(--primary);
        color: var(--text);
      }

      .body {
        padding: 12px 14px 20px;
        overflow-y: auto;
        flex: 1;
        display: flex;
        flex-direction: column;
        gap: 14px;
      }

      .card {
        background: var(--bg-card);
        border: 1px solid var(--border);
        border-radius: 18px;
        padding: 13px;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .card.accent { background: var(--bg-card-accent); border-color: var(--border-accent); }
      .card.emerald { background: var(--emerald-bg); border-color: var(--emerald-border); color: var(--text); }

      .lbl { display: block; font-size: 13px; font-weight: 800; color: var(--text); margin-bottom: 4px; }
      .sub-lbl { display: block; font-size: 12px; font-weight: 700; color: var(--text-muted); margin-bottom: 4px; }
      .row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
      .grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
      .grid-3 { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 6px; }

      .input, .select {
        width: 100%;
        min-height: 44px;
        padding: 10px 12px;
        border-radius: 13px;
        border: 1.5px solid var(--border);
        background: var(--bg-input);
        color: var(--text);
        font-size: 15px;
        font-weight: 700;
        outline: none;
      }
      .input::placeholder { color: var(--text-muted); font-weight: 500; }
      .input:focus, .select:focus { border-color: var(--primary); box-shadow: 0 0 0 3px rgba(108, 92, 231, 0.22); }
      .input.stop-edit {
        border: 2px solid var(--emerald-border);
        background: var(--emerald-bg);
      }
      .input.odo-big {
        font-size: 20px;
        letter-spacing: 0.06em;
        text-align: center;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      }

      .quick-chips {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        margin-top: 2px;
      }
      .q-chip {
        border: 1px solid var(--border);
        background: var(--bg-card);
        color: var(--text);
        padding: 7px 11px;
        border-radius: 9999px;
        font-size: 12px;
        font-weight: 800;
        cursor: pointer;
      }
      .q-chip.active {
        background: var(--primary);
        border-color: var(--primary);
        color: #ffffff;
      }

      .pill-btn {
        min-height: 44px;
        padding: 10px 12px;
        border-radius: 13px;
        font-size: 14px;
        font-weight: 800;
        border: 1.5px solid var(--border);
        background: var(--bg-input);
        color: var(--text);
        cursor: pointer;
        width: 100%;
        transition: all .14s;
      }
      .pill-btn.active {
        background: var(--primary);
        border-color: var(--primary);
        color: #ffffff;
        box-shadow: 0 4px 14px rgba(108, 92, 231, 0.35);
      }

      .run-btn {
        width: 100%;
        min-height: 52px;
        padding: 14px 16px;
        border-radius: 16px;
        border: none;
        background: linear-gradient(135deg, #6c5ce7 0%, #4f46e5 100%);
        color: #ffffff;
        font-size: 15px;
        font-weight: 900;
        box-shadow: 0 10px 26px rgba(91, 76, 230, 0.42);
        cursor: pointer;
      }
      .run-btn:active { opacity: 0.88; transform: scale(0.99); }

      .dark-btn {
        width: 100%;
        min-height: 42px;
        padding: 10px;
        border-radius: 12px;
        border: none;
        background: var(--primary);
        color: #ffffff;
        font-size: 13px;
        font-weight: 800;
        cursor: pointer;
      }
      .sm-btn {
        min-height: 36px;
        padding: 7px 12px;
        border-radius: 10px;
        border: 1px solid var(--border);
        background: var(--bg-subtle);
        color: var(--text);
        font-size: 12px;
        font-weight: 800;
        cursor: pointer;
        white-space: nowrap;
      }
      .sm-btn.primary { background: var(--primary); border-color: var(--primary); color: #ffffff; }
      .sm-btn.emerald { background: var(--emerald); border-color: var(--emerald); color: #ffffff; }

      .list-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        background: var(--bg-input);
        border: 1px solid var(--border);
        padding: 9px 11px;
        border-radius: 12px;
        font-size: 13px;
        gap: 8px;
      }
      .truncate { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 700; color: var(--text); }
      .del-btn { border: none; background: transparent; color: var(--danger); font-size: 12px; font-weight: 800; cursor: pointer; padding: 4px 8px; }

      .toast {
        display: none;
        position: fixed;
        top: 0;
        left: 0;
        right: 0;
        z-index: 2147483647;
        background: rgba(15, 23, 42, 0.92);
        color: #ffffff;
        font-size: 12px;
        font-weight: 800;
        line-height: 1.25;
        padding: 3px 10px;
        border-radius: 0 0 10px 10px;
        max-height: 2.6em;
        overflow: hidden;
        text-align: center;
        pointer-events: none; /* a status strip must never block page buttons */
      }
      .toast.show { display: block; }

      .calib-banner {
        display: none;
        position: fixed;
        top: 16px;
        left: 50%;
        transform: translateX(-50%);
        z-index: 2147483647;
        background: #dc2626;
        color: #fff;
        padding: 10px 14px;
        border-radius: 14px;
        font-size: 13px;
        font-weight: 800;
        align-items: center;
        gap: 10px;
        box-shadow: 0 10px 25px rgba(220,38,38,0.45);
      }
      .calib-banner.show { display: flex; }

      .sandbox-banner {
        display: none;
        position: fixed;
        top: 0;
        left: 0;
        right: 0;
        z-index: 2147483647;
        background: linear-gradient(90deg, #b91c1c 0%, #d97706 100%);
        color: #ffffff;
        padding: 7px 12px;
        font-size: 12px;
        font-weight: 900;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        box-shadow: 0 4px 14px rgba(0, 0, 0, 0.35);
      }
      .sandbox-banner.show { display: flex; }

      .ticket-hud {
        display: none;
        flex-direction: column;
        gap: 7px;
        pointer-events: auto;
      }
      .ticket-hud.show { display: flex; }
      .ticket-hud button, .ticket-hud .hud-btn { pointer-events: auto; }
      .ticket-hud .hud-actions { flex-direction: column; align-items: stretch; }
      .hud-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
      .hud-title { font-size: 12px; font-weight: 900; color: #f8fafc; }
      .hud-sub { font-size: 11px; font-weight: 700; color: #a5b4fc; }
      .hud-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
      .hud-btn {
        border: 1px solid rgba(255,255,255,0.18);
        background: #1c2640;
        color: #ffffff;
        border-radius: 10px;
        padding: 6px 10px;
        font-size: 11px;
        font-weight: 800;
        cursor: pointer;
        white-space: nowrap;
      }
      .hud-btn.primary { background: #5b4ce6; border-color: #818cf8; }
      .hud-btn.emerald { background: #059669; border-color: #34d399; }
      .hud-btn.amber { background: #d97706; border-color: #fbbf24; }
      .hud-btn.danger { background: #dc2626; border-color: #f87171; }

      .qf-modal-overlay {
        display: none;
        position: fixed;
        inset: 0;
        z-index: 2147483647;
        background: rgba(2, 6, 23, 0.78);
        backdrop-filter: blur(5px);
        align-items: center;
        justify-content: center;
        padding: 16px;
      }
      .qf-modal-overlay.open { display: flex; }
      .qf-modal-card {
        background: var(--bg-sheet);
        color: var(--text);
        width: 100%;
        max-width: 420px;
        border-radius: 22px;
        border: 1px solid var(--border);
        box-shadow: 0 20px 48px rgba(0, 0, 0, 0.55);
        padding: 16px;
        display: flex;
        flex-direction: column;
        gap: 12px;
        max-height: 86vh;
        overflow-y: auto;
      }

      /* Searchable Autocomplete Combobox */
      .ac-wrap { position: relative; width: 100%; }
      .ac-input-wrap { position: relative; display: flex; align-items: center; }
      .ac-input { padding-left: 34px !important; }
      .ac-clear {
        position: absolute;
        left: 7px;
        top: 50%;
        transform: translateY(-50%);
        width: 24px;
        height: 24px;
        border-radius: 9999px;
        border: none;
        background: var(--bg-subtle);
        color: var(--text-muted);
        font-size: 12px;
        font-weight: 900;
        cursor: pointer;
        display: none;
        align-items: center;
        justify-content: center;
        padding: 0;
      }
      .ac-clear.show { display: inline-flex; }
      .ac-list {
        display: none;
        position: absolute;
        top: calc(100% + 4px);
        left: 0;
        right: 0;
        z-index: 999;
        background: var(--bg-sheet);
        border: 1.5px solid var(--primary);
        border-radius: 14px;
        max-height: 205px;
        overflow-y: auto;
        box-shadow: 0 14px 32px rgba(0, 0, 0, 0.52);
        padding: 4px;
      }
      .ac-list.open { display: block; }
      .ac-list.up { top: auto; bottom: calc(100% + 4px); }
      .ac-item {
        width: 100%;
        text-align: right;
        border: none;
        background: transparent;
        color: var(--text);
        padding: 9px 10px;
        border-radius: 10px;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        font-size: 13px;
        font-weight: 700;
      }
      .ac-item:hover, .ac-item:active { background: rgba(108, 92, 231, 0.24); }
      .ac-main { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .ac-sub { font-size: 11px; color: var(--text-muted); font-weight: 600; flex-shrink: 0; }
      .ac-badge {
        font-size: 10px;
        font-weight: 800;
        padding: 2px 7px;
        border-radius: 9999px;
        background: rgba(108, 92, 231, 0.22);
        color: #a5b4fc;
        flex-shrink: 0;
      }
      .ac-empty { padding: 10px 12px; font-size: 12px; color: var(--text-muted); text-align: center; font-weight: 600; }
    </style>

    <div id="qf-sandbox-banner" class="sandbox-banner">
      <span id="qf-sandbox-banner-text">🧪 מצב בדיקה פעיל — שליחת כרטיס חסומה! (לא תקף לנסיעה)</span>
      <button id="qf-sandbox-off" type="button" class="hud-btn danger">כבה</button>
    </div>

    <div id="qf-dock" class="qf-dock">
      <button id="qf-fab" type="button" class="quickfill-fab" aria-label="מילוי מהיר">⚡</button>
      <div id="qf-panel" class="qf-panel">
        <div id="qf-assign-alert" class="qf-alert"></div>
        <button id="qp-fill" type="button" class="hud-btn primary">⚡ מילוי מהיר</button>
        <div id="qf-ticket-hud" class="ticket-hud"></div>
      </div>
    </div>
    <div id="qf-close-modal" class="qf-modal-overlay"></div>

    <div id="qf-toast" class="toast"></div>
    <div id="qf-calib-banner" class="calib-banner">
      <span id="qf-calib-text">גע בשדה בדף...</span>
      <button id="qf-calib-cancel" type="button" class="sm-btn">ביטול</button>
    </div>

    <div id="qf-drawer" class="drawer-overlay">
      <div id="qf-sheet" class="sheet">
        <div class="sheet-header">
          <div class="sheet-title-wrap">
            <span style="font-size:20px;">⚡</span>
            <div>
              <h2 class="sheet-title">מילוי מהיר • SmartBase <span style="font-size:11px;opacity:0.65;font-weight:700;">v${SCRIPT_VERSION}</span></h2>
              <p id="qf-subtitle" class="sheet-sub">שלב 1 • תכנון נסיעה ומסלולים</p>
            </div>
          </div>
          <div class="header-actions">
            <button id="qf-theme-toggle" type="button" class="icon-btn" title="החלף מצב כהה/בהיר">☀️</button>
            <button id="qf-close" type="button" class="icon-btn">✕</button>
          </div>
        </div>

        <div class="tabs">
          <button id="tab-fill" type="button" class="tab-btn active">⚡ מילוי מהיר</button>
          <button id="tab-trip" type="button" class="tab-btn">🚗 נסיעה</button>
          <button id="tab-manage" type="button" class="tab-btn">⚙️ ניהול</button>
        </div>

        <div id="qf-step-bar" class="step-bar">
          <button type="button" class="step-chip" data-step="1">1. נסיעה</button>
          <button type="button" class="step-chip" data-step="2">2. רכב וצוות</button>
          <button type="button" class="step-chip" data-step="3">3. חתימה וק"מ</button>
        </div>

        <div id="qf-body" class="body"></div>
      </div>
    </div>
  `;

  const fab = shadow.getElementById('qf-fab');
  const dock = shadow.getElementById('qf-dock');
  const dockPanel = shadow.getElementById('qf-panel');
  const drawer = shadow.getElementById('qf-drawer');
  const sheet = shadow.getElementById('qf-sheet');
  const closeBtn = shadow.getElementById('qf-close');
  const themeBtn = shadow.getElementById('qf-theme-toggle');
  const subtitleEl = shadow.getElementById('qf-subtitle');
  const stepBar = shadow.getElementById('qf-step-bar');
  const bodyEl = shadow.getElementById('qf-body');
  const toastEl = shadow.getElementById('qf-toast');
  const calibBanner = shadow.getElementById('qf-calib-banner');
  const calibText = shadow.getElementById('qf-calib-text');
  const calibCancel = shadow.getElementById('qf-calib-cancel');
  const sandboxBanner = shadow.getElementById('qf-sandbox-banner');
  const sandboxBannerText = shadow.getElementById('qf-sandbox-banner-text');
  const sandboxOffBtn = shadow.getElementById('qf-sandbox-off');
  const ticketHud = shadow.getElementById('qf-ticket-hud');
  const closeModal = shadow.getElementById('qf-close-modal');

  function syncSandboxBanner() {
    if (!sandboxBanner) return;
    const active = isSandboxMode();
    sandboxBanner.classList.toggle('show', active);
    if (sandboxBannerText && active) {
      const blockedCount = Array.isArray(window.__SB_QF_BLOCKED_LOG__) ? window.__SB_QF_BLOCKED_LOG__.length : 0;
      sandboxBannerText.textContent = blockedCount > 0
        ? `🧪 מצב בדיקה פעיל — שליחה חסומה! (נחסמו: ${blockedCount})`
        : '🧪 מצב בדיקה פעיל — שליחת כרטיס חסומה! (לא תקף לנסיעה)';
    }
  }
  sandboxOffBtn.addEventListener('click', () => {
    setSandboxMode(false);
    showToast('מצב בדיקה כובה — שליחת כרטיס פעילה כרגיל');
    if (extState.open) render();
  });

  function applyTheme() {
    const isLight = appData.theme === 'light';
    sheet.classList.toggle('theme-light', isLight);
    themeBtn.textContent = isLight ? '🌙' : '☀️';
  }

  let toastTimer = null;
  function showToast(msg) {
    if (!msg) return;
    sessRec('toast', String(msg).split(':')[0]);
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2800);
  }

  function openDrawer(autoDetect = true) {
    if (autoDetect && extState.tab === 'fill') {
      const detected = detectCurrentPageStep();
      extState.step = detected > 0 ? detected : 1;
    }
    extState.open = true;
    applyTheme();
    drawer.classList.add('open');
    render();
  }

  function closeDrawer() {
    extState.open = false;
    drawer.classList.remove('open');
  }

  // ---------------------------------------------------------------------------
  // 5. Render Views (Focused, Scannable, Zero Clutter)
  // ---------------------------------------------------------------------------
  function syncTripTabBadge() {
    const tripTabBtn = shadow.getElementById('tab-trip');
    if (!tripTabBtn) return;
    const trip = getLiveTripState();
    const watch = getNativeSignWatchState().active ? { active: true } : getSignWatchState();
    tripTabBtn.textContent = (trip.active || watch.active) ? '🚗 נסיעה ●' : '🚗 נסיעה';
  }

  function render() {
    sessRec('render', 'tab=' + extState.tab + ' step=' + extState.step);
    applyTheme();
    shadow.getElementById('tab-fill').classList.toggle('active', extState.tab === 'fill');
    shadow.getElementById('tab-trip').classList.toggle('active', extState.tab === 'trip');
    shadow.getElementById('tab-manage').classList.toggle('active', extState.tab === 'manage');
    syncTripTabBadge();
    stepBar.style.display = extState.tab === 'fill' ? 'grid' : 'none';

    shadow.querySelectorAll('.step-chip').forEach(btn => {
      btn.classList.toggle('active', Number(btn.getAttribute('data-step')) === extState.step);
    });

    if (extState.tab === 'manage') {
      subtitleEl.textContent = 'ניהול ת"ז קבועה, מסלולים, רכבים ואנשים';
      renderManage();
    } else if (extState.tab === 'trip') {
      subtitleEl.textContent = 'מעקב נסיעה חי • GPS, חתימות וסגירה מהירה';
      renderTripTab();
    } else if (extState.step === 1) {
      subtitleEl.textContent = 'שלב 1 • תכנון נסיעה ומסלולים';
      renderStep1();
    } else if (extState.step === 2) {
      subtitleEl.textContent = 'שלב 2 • רכב, נהג, מפקד משימה ומשלח';
      renderStep2();
    } else {
      subtitleEl.textContent = 'שלב 3 • אישור הנחיות, חתימה וקילומטראז\'';
      renderStep3();
    }
  }

  // ---------------------------------------------------------------------------
  // 5B. Full End-to-End Autopilot Runner (Home -> Step 1 -> Step 2 -> Step 3 -> Signature!)
  // ---------------------------------------------------------------------------
  let isAutopilotRunning = false;

  async function executeStep1OnPage() {
    const cleanOrigin = extState.quickOrigin.trim();
    const cleanStop = extState.quickStop.trim();
    const cleanDest = extState.quickDest.trim();

    // -------------------------------------------------------------------------
    // A. Direct React 18 Fiber Engine for Real SmartBase (CreateMission.js)
    // -------------------------------------------------------------------------
    if (findMissionContext()) {
      // 1. Wait up to 4s for GET /workcard/suggestedStation options to load on Station Autocomplete
      const stationOptions = await waitForCondition(() => {
        const inputs = document.querySelectorAll('.main-stepper input, input[type="text"]:not([readonly]):not(.MuiSelect-nativeInput)');
        for (let i = 0; i < inputs.length; i++) {
          let f = getReactFiber(inputs[i]);
          for (let d = 0; f && d < 35; d++, f = f.return) {
            const mp = f.memoizedProps;
            if (mp && Array.isArray(mp.options) && typeof mp.getOptionLabel === 'function' && mp.options.length > 0) {
              return mp.options;
            }
          }
        }
        return null;
      }, 4000, 120);
      if (stationOptions) cacheStationsFromApi('suggestedstation', stationOptions);

      const resOrigin = resolveStationName(cleanOrigin, stationOptions);
      const resStop = cleanStop ? resolveStationName(cleanStop, stationOptions) : '';
      const resDest = resolveStationName(cleanDest, stationOptions);
      const desiredStations = resStop ? [resOrigin, resStop, resDest] : [resOrigin, resDest];

      const ctx1 = findMissionContext();
      if (ctx1) {
        ctx1.setStations(desiredStations);
        const validCount = desiredStations.filter(s => String(s || '').trim() !== '').length >= 2;
        ctx1.setFieldValidity(prev => ({
          ...prev,
          missionRideDetails: {
            ...(prev && prev.missionRideDetails),
            stations: { isValid: validCount, error: validCount ? '' : 'יש לבחור לפחות שני מקומות' }
          }
        }));
      }
      await delay(180);

      // 2. Select Mission Purpose via #targetId's MUI <Select> onChange + MenuItem values
      if (extState.quickPurpose) {
        const selectInfo = await waitForCondition(() => {
          const el = document.getElementById('targetId') || document.querySelector('.MuiSelect-select');
          if (!el) return null;
          let f = getReactFiber(el);
          for (let d = 0; f && d < 32; d++, f = f.return) {
            const mp = f.memoizedProps;
            if (
              mp &&
              typeof mp.onChange === 'function' &&
              Array.isArray(mp.children) &&
              mp.children.length > 0 &&
              mp.children.some(c => c && c.props && c.props.value !== undefined)
            ) {
              return { el, onChange: mp.onChange, items: mp.children };
            }
          }
          return null;
        }, 4000, 120);

        if (selectInfo) {
          const want = normHeb(extState.quickPurpose);
          let matchedItem = selectInfo.items.find(it => it && it.props && normHeb(it.props.children) === want);
          if (!matchedItem) {
            matchedItem = selectInfo.items.find(it => it && it.props && normHeb(it.props.children).includes(want));
          }
          if (matchedItem && matchedItem.props && matchedItem.props.value !== undefined) {
            selectInfo.onChange({ target: { value: matchedItem.props.value } });
            highlightPageEl(selectInfo.el);
            await delay(180);
          }
        } else {
          await selectPurposeOnStep1(extState.quickPurpose);
        }
      }

      // 3. Select Trip Type ("נסיעה מנהלתית" / "נסיעה מבצעית") if target requires it
      const tripBtns = Array.from(document.querySelectorAll('button'))
        .filter(b => !b.closest('#sb-qf-host') && b.textContent.trim() === extState.quickTripType);
      if (tripBtns.length > 0) {
        const tripBtn = tripBtns[0];
        safeReactClick(tripBtn);
        const desiredEnum = extState.quickTripType === 'נסיעה מבצעית' ? 'OPERATIONAL' : 'ADMINISTRATIVE';
        const ctxNow = findMissionContext();
        if (ctxNow && typeof ctxNow.setMissionType === 'function') {
          ctxNow.setMissionType(desiredEnum);
        }
        highlightPageEl(tripBtn);
        await delay(160);
      }

      // 4. Wait for Step 1 ride validity & advance to Step 2
      const ready1 = await waitForCondition(() => {
        const ctx = findMissionContext();
        const rideDetails = ctx && ctx.fieldValidity && ctx.fieldValidity.missionRideDetails;
        const rideValid = rideDetails && Object.values(rideDetails).every(v => v && v.isValid);
        const contBtns = Array.from(document.querySelectorAll('button#continue, button[id="continue"], button[aria-label="continue"]'))
          .filter(b => !b.closest('#sb-qf-host'));
        const step1Btn = contBtns[0] || null;
        if (step1Btn && !step1Btn.disabled) return { btn: step1Btn, rideValid: true };
        if (rideValid) return { btn: step1Btn, rideValid: true };
        return null;
      }, 3800, 120);

      if (!ready1) return false;

      if (ready1.btn && !ready1.btn.disabled) {
        safeReactClick(ready1.btn);
      } else {
        const sw = findSwipperContext();
        if (sw && typeof sw.passToNextView === 'function') sw.passToNextView();
      }

      let arrived2 = await waitForCondition(() => detectCurrentPageStep() === 2, 2500, 120);
      if (!arrived2) {
        const sw = findSwipperContext();
        if (sw && typeof sw.passToNextView === 'function' && sw.viewIndex === 0) {
          sw.passToNextView();
          arrived2 = await waitForCondition(() => detectCurrentPageStep() === 2, 2200, 120);
        }
      }
      await delay(260);
      return Boolean(arrived2);
    }

    // -------------------------------------------------------------------------
    // B. DOM Fallback (for smartbase.html local demo)
    // -------------------------------------------------------------------------
    const originEl = findField('origin');
    if (originEl && cleanOrigin) {
      await fillSmartDropdownOrInput(originEl, cleanOrigin);
      await waitForOverlayToClose();
    }

    if (cleanStop) {
      await addAndFillStopOnStep1(cleanStop);
      await waitForOverlayToClose();
    }

    const destEl = findField('dest');
    if (destEl && cleanDest) {
      await fillSmartDropdownOrInput(destEl, cleanDest);
      await waitForOverlayToClose();
    }

    if (extState.quickPurpose) {
      await selectPurposeOnStep1(extState.quickPurpose);
      await waitForOverlayToClose();
    }

    const tripBtn = findButtonByText([extState.quickTripType]);
    if (tripBtn) {
      robustClick(tripBtn);
      await delay(200);
    }

    const clickedNext = await clickEnabledNextButton('nextStep1Btn', 3500);
    if (!clickedNext) return false;

    const arrivedStep2 = await waitForCondition(() => detectCurrentPageStep() === 2, 6000, 150);
    await delay(300);
    return Boolean(arrivedStep2);
  }

  async function triggerReactButtonByExactText(labels) {
    const list = Array.isArray(labels) ? labels : [labels];
    const allBtns = Array.from(document.querySelectorAll('button, [role="button"]')).filter(b => !b.closest('#sb-qf-host'));
    const norm = el => (el.textContent || '').replace(/\s+/g, ' ').trim();
    for (const txt of list) {
      const btn = allBtns.find(b => isVisible(b) && norm(b) === txt) ||
                  allBtns.find(b => norm(b) === txt);
      if (btn) {
        safeReactClick(btn);
        highlightPageEl(btn);
        return btn;
      }
    }
    return null;
  }

  async function fillOfficialIdByFactorType(factorTypeId, rawId, timeoutMs = 6000) {
    const cleanId = String(rawId || '').replace(/\D/g, '').slice(0, 9);
    if (cleanId.length !== 9) return false;

    const idInput = await waitForCondition(() => findOfficialIdInput(factorTypeId), timeoutMs, 120);
    if (!idInput) {
      apTrace(`step2:noIdInput:role=${factorTypeId}:id=${maskIdNumber(cleanId)}`);
      return false;
    }

    let filledViaFiber = false;
    let f = getReactFiber(idInput);
    for (let d = 0; f && d < 32; d++, f = f.return) {
      const mp = f.memoizedProps;
      if (mp && typeof mp.onInputChange === 'function') {
        try {
          await mp.onInputChange(null, cleanId, 'input');
          filledViaFiber = true;
          break;
        } catch (_) {
          filledViaFiber = false;
        }
      }
    }

    if (!filledViaFiber) {
      setNativeInputValue(idInput, cleanId);
      idInput.dispatchEvent(new Event('blur', { bubbles: true }));
    } else {
      highlightPageEl(idInput);
    }
    return true;
  }

  async function fillAndVerifyOfficialRole(factorTypeId, rawId, resolveTimeoutMs = 6000) {
    const def = OFFICIAL_ROLE_DEFS[factorTypeId];
    const cleanId = String(rawId || '').replace(/\D/g, '').slice(0, 9);
    if (!def || cleanId.length !== 9) return { filled: false, resolved: false };

    const isOwnId = cleanId === appData.myId;
    if (!isOwnId) {
      registerPersonIdForAutoName(cleanId, def.key, def.role);
    } else {
      clearPendingNameLookupForRole(def.key);
    }

    const filled = await fillOfficialIdByFactorType(factorTypeId, cleanId, 6000);
    if (!filled) {
      clearPendingNameLookupForRole(def.key);
      try {
        if (typeof logPeopleSave === 'function') {
          logPeopleSave({ role: def.role, id: cleanId, nameLen: 0, outcome: 'REJECTED', reason: 'lookup_timeout', src: 'step2_fill' });
        }
      } catch (_) {}
      showToast('ת"ז לא זוהתה ב-SmartBase');
      return { filled: false, resolved: false };
    }

    const resolvedName = await waitForCondition(
      () => resolveOfficialNameNow(factorTypeId, cleanId),
      resolveTimeoutMs,
      150
    );

    if (resolvedName && !isOwnId) {
      upsertSavedPersonFullName(cleanId, resolvedName, def.role, { src: 'step2_fill' });
    }
    learnNamesFromSmartBaseState();

    if (isOwnId) {
      if (!resolvedName) {
        try {
          if (typeof logPeopleSave === 'function') {
            logPeopleSave({ role: def.role, id: cleanId, nameLen: 0, outcome: 'REJECTED', reason: 'lookup_timeout', src: 'step2_fill' });
          }
        } catch (_) {}
        apTrace(`step2:idNotResolved:role=${def.key}:id=${maskIdNumber(cleanId)}`);
        showToast('ת"ז לא זוהתה ב-SmartBase');
        return { filled: true, resolved: false };
      }
      apTrace(`step2:idResolved:role=${def.key}:id=${maskIdNumber(cleanId)}`);
      return { filled: true, resolved: true };
    }

    const saved = (appData.people || []).find(p => p && String(p.id || '').replace(/\D/g, '') === cleanId);
    const landedWithRealName = Boolean(resolvedName && saved && !isPlaceholderPersonName(saved));
    // Person already saved with a real name: SmartBase may not return a name for people it does not
    // know (empty name/phone on its card). That is not a failure; keep the saved name, no error toast.
    const manualNameKey = { driver: 'driverCustomName', cmd: 'cmdCustomName', disp: 'dispCustomName' }[def.key];
    let manualName = manualNameKey && typeof extState !== 'undefined' && extState ? sanitizeResolvedPersonName(extState[manualNameKey]) : '';
    if (!manualName && typeof extState !== 'undefined' && extState) {
      // Same unknown ID used in several crew roles: the name typed in any of them applies.
      [['driverChoice', 'driverPersonId', 'driverCustomId', 'driverCustomName'], ['cmdChoice', 'cmdPersonId', 'cmdCustomId', 'cmdCustomName'], ['dispChoice', 'dispPersonId', 'dispCustomId', 'dispCustomName']].forEach(([ch, pid, cid, cn]) => {
        if (manualName || extState[ch] !== 'person') return;
        const rid = String(extState[pid] === '__NEW__' ? extState[cid] : extState[pid] || '').replace(/\D/g, '');
        if (rid === cleanId) manualName = sanitizeResolvedPersonName(extState[cn]);
      });
    }
    if (!landedWithRealName && !resolvedName && manualName && isValidResolvedPersonName(manualName)) {
      const up = upsertSavedPersonFullName(cleanId, manualName, def.role, { src: 'manual_name' });
      const nowSaved = (appData.people || []).find(p => p && String(p.id || '').replace(/\D/g, '') === cleanId);
      if (up.changed || (nowSaved && !isPlaceholderPersonName(nowSaved))) {
        try { saveData(); } catch (_) {}
        clearPendingNameLookupForRole(def.key);
        apTrace(`step2:idManualName:role=${def.key}:id=${maskIdNumber(cleanId)}`);
        showToast('✓ השם שהזנת נשמר לת"ז');
        return { filled: true, resolved: true };
      }
    }
    if (!landedWithRealName && !resolvedName && saved && !isPlaceholderPersonName(saved)) {
      clearPendingNameLookupForRole(def.key);
      try {
        if (typeof logPeopleSave === 'function') {
          logPeopleSave({ role: def.role, id: cleanId, nameLen: sanitizeResolvedPersonName(saved.name).length, outcome: 'SKIPPED', reason: 'saved_name_kept', src: 'step2_fill' });
        }
      } catch (_) {}
      apTrace(`step2:idSavedNameKept:role=${def.key}:id=${maskIdNumber(cleanId)}`);
      return { filled: true, resolved: true };
    }
    if (!landedWithRealName) {
      clearPendingNameLookupForRole(def.key);
      if (typeof setCrewIdHint === 'function') setCrewIdHint(def.key, cleanId);
      try {
        if (typeof logPeopleSave === 'function') {
          let failReason = 'lookup_timeout';
          const curInp = typeof findOfficialIdInput === 'function' ? findOfficialIdInput(factorTypeId) : null;
          const curDigits = curInp ? String(curInp.value || '').replace(/\D/g, '') : '';
          if (curDigits && curDigits !== cleanId) failReason = 'id_mismatch';
          logPeopleSave({
            role: def.role,
            id: cleanId,
            nameLen: sanitizeResolvedPersonName(resolvedName).length,
            outcome: 'REJECTED',
            reason: failReason,
            src: 'step2_fill'
          });
        }
      } catch (_) {}
      apTrace(`step2:idNotResolved:role=${def.key}:id=${maskIdNumber(cleanId)}`);
      showToast('SmartBase לא החזיר שם לת"ז הזו, השם לא נשמר. אפשר להוסיף שם ידנית בניהול');
      return { filled: true, resolved: false };
    }

    clearPendingNameLookupForRole(def.key);
    apTrace(`step2:idResolved:role=${def.key}:id=${maskIdNumber(cleanId)}`);
    return { filled: true, resolved: true };
  }

  async function executeStep2OnPage() {
    const NEW_ID_VAL = '__NEW__';

    // -------------------------------------------------------------------------
    // A. Direct React 18 Fiber Engine for Real SmartBase (Step 2: ac, uc, oc, dc)
    //    FACTOR_TYPE_IDS: DRIVER = 1, MESHALEAH_COMMANDER = 2, MISSION_COMMANDER = 3
    // -------------------------------------------------------------------------
    if (findMissionContext()) {
      // 1. Vehicle Plate (#vehicle-num — starts 500ms server availability check immediately)
      if (extState.selectedVehiclePlate) {
        const cleanPlate = String(extState.selectedVehiclePlate).replace(/\D/g, '') || String(extState.selectedVehiclePlate).trim();
        const vehInput = document.getElementById('vehicle-num');
        let vehTriggered = false;
        if (vehInput) {
          let f = getReactFiber(vehInput);
          for (let d = 0; f && d < 32; d++, f = f.return) {
            const mp = f.memoizedProps;
            if (mp && typeof mp.onInputChange === 'function') {
              mp.onInputChange(null, cleanPlate, 'input');
              vehTriggered = true;
              break;
            }
          }
          highlightPageEl(vehInput);
        }
        if (!vehTriggered) {
          const ctx = findMissionContext();
          if (ctx && typeof ctx.setPlateNumber === 'function') ctx.setPlateNumber(cleanPlate);
        }
        await delay(140);
      }

      // 2. Driver (FACTOR_TYPE_IDS.DRIVER = 1)
      if (extState.driverChoice === 'me') {
        clearPendingNameLookupForRole('driver');
        await triggerReactButtonByExactText(['אני נהג']);
        await delay(180);
      } else {
        await triggerReactButtonByExactText(['בחירת נהג']);
        await delay(220);
        const drvId = extState.driverPersonId === '__NEW__' ? extState.driverCustomId : extState.driverPersonId;
        if (drvId) {
          const res = await fillAndVerifyOfficialRole(1, drvId);
          if (extState.driverPersonId === NEW_ID_VAL && res.resolved) {
            extState.driverPersonId = drvId;
            extState.driverCustomId = '';
          }
        }
      }

      // 3. Mission Commander (FACTOR_TYPE_IDS.MISSION_COMMANDER = 3)
      if (extState.cmdChoice === 'me') {
        clearPendingNameLookupForRole('cmd');
        await triggerReactButtonByExactText(['אני מפקד משימה', 'אני מפקד']);
        await delay(180);
      } else {
        await triggerReactButtonByExactText(['בחירת מפקד משימה', 'בחירת מפקד']);
        await delay(220);
        const cmdId = extState.cmdPersonId === '__NEW__' ? extState.cmdCustomId : extState.cmdPersonId;
        if (cmdId) {
          const res = await fillAndVerifyOfficialRole(3, cmdId);
          if (extState.cmdPersonId === NEW_ID_VAL && res.resolved) {
            extState.cmdPersonId = cmdId;
            extState.cmdCustomId = '';
          }
        }
      }

      // 4. Dispatcher / Meshaleah Commander (FACTOR_TYPE_IDS.MESHALEAH_COMMANDER = 2)
      //    Note: Privileged users (Keva/AAZ/Vehicle Officer) also get "אני מפקד משלח" / "בחירת מפקד משלח" toggle buttons!
      const dispId = extState.dispPersonId === '__NEW__' ? extState.dispCustomId : extState.dispPersonId;
      const isDispMe = extState.dispChoice === 'me' || (extState.dispChoice !== 'person' && dispId && appData.myId && dispId === appData.myId);
      const hasSelfMeshaleahBtn = Array.from(document.querySelectorAll('button, [role="button"]'))
        .some(b => !b.closest('#sb-qf-host') && ((b.textContent || '').replace(/\s+/g, ' ').trim() === 'אני מפקד משלח' || (b.textContent || '').replace(/\s+/g, ' ').trim() === 'אני משלח'));

      if (isDispMe) {
        clearPendingNameLookupForRole('disp');
        if (hasSelfMeshaleahBtn) {
          await triggerReactButtonByExactText(['אני מפקד משלח', 'אני משלח']);
          await delay(180);
        } else if (appData.myId) {
          await fillAndVerifyOfficialRole(2, appData.myId);
        }
      } else {
        if (hasSelfMeshaleahBtn) {
          await triggerReactButtonByExactText(['בחירת מפקד משלח', 'בחירת משלח']);
          await delay(220);
        }
        if (dispId) {
          const res = await fillAndVerifyOfficialRole(2, dispId);
          if (extState.dispPersonId === NEW_ID_VAL && res.resolved) {
            extState.dispPersonId = dispId;
            extState.dispCustomId = '';
          }
        }
      }

      // 5. Poll up to 8s for IDF server to validate plate + officials (isLoaded:true) & enable Step 2 #continue
      const step2NextBtn = await waitForCondition(() => {
        learnNamesFromSmartBaseState();
        const contBtns = Array.from(document.querySelectorAll('button#continue, button[id="continue"], button[aria-label="continue"]'))
          .filter(b => !b.closest('#sb-qf-host'));
        const activeBtn = contBtns.find(b => isVisible(b) && !b.disabled) || (contBtns[1] && !contBtns[1].disabled ? contBtns[1] : null);
        return activeBtn || null;
      }, 8000, 160);

      learnNamesFromSmartBaseState();
      if (!step2NextBtn) {
        apTrace('step2:noNextBtn');
        return false;
      }

      apTrace('step2:clickNext');
      safeReactClick(step2NextBtn);

      let arrived3 = await waitForCondition(() => {
        return detectCurrentPageStep() === 3 || hasVisibleText('שמרנו את המשימה שלך');
      }, 3000, 140);

      if (!arrived3) {
        const sw = findSwipperContext();
        if (sw && typeof sw.passToNextView === 'function' && sw.viewIndex === 1) {
          apTrace('step2:passToNextView');
          sw.passToNextView();
          arrived3 = await waitForCondition(() => {
            return detectCurrentPageStep() === 3 || hasVisibleText('שמרנו את המשימה שלך');
          }, 3000, 140);
        }
      }

      apTrace('step2:arrived3=' + Boolean(arrived3));
      await delay(280);
      return Boolean(arrived3);
    }

    // -------------------------------------------------------------------------
    // B. DOM Fallback (for smartbase.html local demo / non-context Step 2)
    // -------------------------------------------------------------------------
    if (extState.selectedVehiclePlate) {
      const plateEl = findField('plate');
      if (plateEl) {
        await fillSmartDropdownOrInput(plateEl, extState.selectedVehiclePlate);
        await waitForOverlayToClose();
      }
    }

    if (extState.driverChoice === 'me') {
      clearPendingNameLookupForRole('driver');
      const btn = findButtonByText(['אני נהג']);
      if (btn) robustClick(btn);
      await delay(200);
      const drvEl = findOfficialIdInput(1) || findField('driverId');
      if (drvEl && isVisible(drvEl) && appData.myId) setNativeInputValue(drvEl, appData.myId);
    } else {
      const btn = findButtonByText(['בחירת נהג']);
      if (btn) robustClick(btn);
      await delay(260);
      const drvId = extState.driverPersonId === '__NEW__' ? extState.driverCustomId : extState.driverPersonId;
      if (drvId) {
        const res = await fillAndVerifyOfficialRole(1, drvId);
        if (extState.driverPersonId === NEW_ID_VAL && res.resolved) {
          extState.driverPersonId = drvId;
          extState.driverCustomId = '';
        }
      }
    }

    if (extState.cmdChoice === 'me') {
      clearPendingNameLookupForRole('cmd');
      const btn = findButtonByText(['אני מפקד משימה', 'אני מפקד']);
      if (btn) robustClick(btn);
      await delay(200);
      const cmdEl = findOfficialIdInput(3) || findField('cmdId');
      if (cmdEl && isVisible(cmdEl) && appData.myId) setNativeInputValue(cmdEl, appData.myId);
    } else {
      const btn = findButtonByText(['בחירת מפקד משימה', 'בחירת מפקד']);
      if (btn) robustClick(btn);
      await delay(260);
      const cmdId = extState.cmdPersonId === '__NEW__' ? extState.cmdCustomId : extState.cmdPersonId;
      if (cmdId) {
        const res = await fillAndVerifyOfficialRole(3, cmdId);
        if (extState.cmdPersonId === NEW_ID_VAL && res.resolved) {
          extState.cmdPersonId = cmdId;
          extState.cmdCustomId = '';
        }
      }
    }

    if (extState.dispChoice === 'me') {
      clearPendingNameLookupForRole('disp');
      const btn = findButtonByText(['אני מפקד משלח', 'אני משלח']);
      if (btn) robustClick(btn);
      await delay(180);
      const dispEl = findOfficialIdInput(2) || findField('dispId');
      if (dispEl && isVisible(dispEl) && appData.myId) {
        setNativeInputValue(dispEl, appData.myId);
        dispEl.dispatchEvent(new Event('blur', { bubbles: true }));
      }
    } else {
      const btn = findButtonByText(['בחירת מפקד משלח', 'בחירת משלח']);
      if (btn) robustClick(btn);
      await delay(200);
      const dispId = extState.dispPersonId === '__NEW__' ? extState.dispCustomId : extState.dispPersonId;
      if (dispId) {
        const res = await fillAndVerifyOfficialRole(2, dispId);
        if (extState.dispPersonId === NEW_ID_VAL && res.resolved) {
          extState.dispPersonId = dispId;
          extState.dispCustomId = '';
        }
      }
    }

    const clickedNext = await clickEnabledNextButton('nextStep2Btn', 5500);
    if (!clickedNext) return false;

    const arrivedStep3 = await waitForCondition(() => {
      return detectCurrentPageStep() === 3 || hasVisibleText('שמרנו את המשימה שלך');
    }, 6500, 150);
    await delay(300);
    return Boolean(arrivedStep3);
  }

  // Multi-strategy opener for Step 3 ("קראתי והבנתי" -> "חתימה דיגיטלית"), never unchecking an already-checked box
  // After step 3 saved the mission ("שמרנו את המשימה שלך" dialog): press its final button, then open the first
  // ticket in the Updates list. Runs once per page load per ticket; never presses anything else.
  async function finishSavedDialogAndOpenFirstTicket() {
    if (window.__SB_QF_FINAL_OPEN_TS__ && Date.now() - window.__SB_QF_FINAL_OPEN_TS__ < 60000) return false;
    if (!hasVisibleText('שמרנו את המשימה שלך')) {
      // the server answer may still be on its way after the save press
      await waitForCondition(() => hasVisibleText('שמרנו את המשימה שלך'), 6000, 150);
    }
    if (!hasVisibleText('שמרנו את המשימה שלך')) return false;
    window.__SB_QF_FINAL_OPEN_TS__ = Date.now();
    apTrace('final:savedDialog');
    const dialogGone = () => !hasVisibleText('שמרנו את המשימה שלך');
    for (let attempt = 1; attempt <= 6 && !dialogGone(); attempt++) {
      let dlg = Array.from(document.querySelectorAll('[role="dialog"], .MuiDialog-root, .MuiModal-root'))
        .find(el => !el.closest('#sb-qf-host') && isVisible(el) && (el.textContent || '').includes('שמרנו את המשימה שלך')) || null;
      if (!dlg) {
        const leaf = Array.from(document.querySelectorAll('*'))
          .find(el => !el.closest('#sb-qf-host') && el.children.length === 0 && isVisible(el) && (el.textContent || '').includes('שמרנו את המשימה שלך'));
        for (let cur = leaf && leaf.parentElement; cur && cur !== document.body; cur = cur.parentElement) {
          if (Array.from(cur.querySelectorAll('button, [role="button"]')).some(b => !b.closest('#sb-qf-host') && !b.disabled && isVisible(b))) { dlg = cur; break; }
        }
      }
      if (!dlg) { apTrace('final:noDialog'); await delay(300); continue; }
      const btns = Array.from(dlg.querySelectorAll('button, [role="button"]')).filter(b => !b.closest('#sb-qf-host') && !b.disabled && isVisible(b));
      btns.sort((x, y) => x.getBoundingClientRect().bottom - y.getBoundingClientRect().bottom);
      const btn = btns[btns.length - 1] || null;
      if (!btn) { apTrace('final:noButton'); await delay(400); continue; }
      try { btn.scrollIntoView({ block: 'center' }); } catch (_) {}
      robustClick(btn);
      apTrace('final:pressed#' + attempt);
      await waitForCondition(dialogGone, 3500, 150);
    }
    await waitForCondition(() => findFirstPendingTicketCard(), 6000, 200);
    const card = findFirstPendingTicketCard();
    if (appData.autoOpenTicketAfterSave === false) { apTrace('final:autoOpenOff'); return true; }
    if (!card) { apTrace('final:noCard'); return true; }
    robustClick(card);
    apTrace('final:openedFirstTicket');
    await waitForCondition(() => extractOpenTicketMeta().isTicketPage, 6000, 200);
    try { learnNamesFromSmartBaseState(true); } catch (_) {}
    try { scrapeOpenTicketNamesAndOdometer(); } catch (_) {}
    try { startPendingSignWatcher(); } catch (_) {}
    return true;
  }

  // Ticket opened by another crew member: I only have to sign. The km is already entered by them and is never touched here.
  function capturePreCosignMeta() {
    try {
      const openMeta = extractOpenTicketMeta();
      if (openMeta.isTicketPage) {
        return {
          ticketId: openMeta.ticketId || '',
          route: openMeta.route || '',
          plate: openMeta.plate || '',
          startOdo: openMeta.startOdo || 0,
          ticketUrl: openMeta.ticketId ? `${location.origin}/#/task/${openMeta.ticketId}` : location.href,
          isOtherPersonsTicket: true
        };
      }
      const btn = findCosignButton();
      const card = (btn && findEnclosingTicketCard(btn, [btn])) || findFirstPendingTicketCard();
      const cardTxt = card ? String(card.innerText || card.textContent || '') : '';
      const tid = card ? (extractCardTicketId(card, btn || card) || '') : '';
      const route = extractRouteFromCardText(cardTxt);
      const cached = pickNewestMissionFromCache({ ticketId: tid, route, preferPending: true, pendingOnly: true });
      const finalTid = tid || (cached ? cached.id : '');
      return {
        ticketId: finalTid,
        route: route || (cached ? cached.route : ''),
        plate: cached ? cached.plate : '',
        startOdo: cached ? cached.startOdo : 0,
        ticketUrl: finalTid ? `${location.origin}/#/task/${finalTid}` : location.href,
        isOtherPersonsTicket: true
      };
    } catch (_) {
      return { ticketId: '', route: '', plate: '', startOdo: 0, ticketUrl: location.href, isOtherPersonsTicket: true };
    }
  }
  async function armWatchAfterCosign(preMeta) {
    try {
      if (isSandboxMode()) return;
      const signStillOpen = () => document.body && (document.body.innerText.includes('חתימה דיגיטלית') ||
        Array.from(document.querySelectorAll('.MuiDialog-root canvas, [role="dialog"] canvas')).some(c => !c.closest('#sb-qf-host') && c.getBoundingClientRect().width > 20));
      await waitForCondition(() => !signStillOpen(), 2500, 150);
      await delay(300);

      const curMeta = extractOpenTicketMeta();
      const curList = detectRequestsListTicketState();
      if (curMeta.isTicketPage && curMeta.isFinished) {
        try { sessRec('sigalert', 'cosign-post: finished ticket, skip watch'); } catch (_) {}
        return;
      }

      const pre = preMeta || {};
      let tid = curMeta.ticketId || pre.ticketId || (!curList.hasYesArrived ? curList.ticketId : '') || '';
      let route = curMeta.route || pre.route || (!curList.hasYesArrived ? curList.route : '') || '';
      let plate = curMeta.plate || pre.plate || '';
      let startOdo = curMeta.startOdo || pre.startOdo || 0;

      const cached = pickNewestMissionFromCache({ ticketId: tid, route, plate, preferPending: true });
      if (cached) {
        if (cached.isClosed) {
          try { sessRec('sigalert', 'cosign-post: closed in missions cache, skip id=' + cached.id); } catch (_) {}
          return;
        }
        if (!tid) tid = cached.id;
        if (!route) route = cached.route;
        if (!plate) plate = cached.plate;
        if (!startOdo) startOdo = cached.startOdo;
      }

      const merged = {
        ticketId: tid,
        route,
        plate,
        startOdo,
        ticketUrl: tid ? `${location.origin}/#/task/${tid}` : (curMeta.isTicketPage ? location.href : (pre.ticketUrl || location.href)),
        isOtherPersonsTicket: true
      };

      let hasYesNow = false;
      if (curMeta.isTicketPage) {
        hasYesNow = curMeta.hasYesArrived;
      } else if (curList.onList) {
        const yesRes = findYesArrivedCandidate({
          ticketId: merged.ticketId,
          route: merged.route,
          plate: merged.plate,
          strict: true,
          requireMatch: true
        });
        hasYesNow = Boolean(yesRes && yesRes.btn);
      }

      if (hasYesNow) {
        handleAllSignedDetected(merged);
        try { sessRec('sigalert', 'cosign-post: all signed, started trip' + (merged.ticketId ? ' id=' + merged.ticketId : '')); } catch (_) {}
        return;
      }

      if (getLiveTripState().active) return;
      const key = merged.ticketId || (merged.route ? 'c:' + merged.route : 'cosign');
      autoSignWatchKey = key;
      lastAutoWatchGuard = '';
      await startPendingSignWatcher(merged);
      try { sessRec('sigalert', 'auto-started sign watch after cosign' + (merged.ticketId ? ' id=' + merged.ticketId : '')); } catch (_) {}
    } catch (_) {}
  }

  let lastCosignLoggedText = '';
  function findCosignButton() {
    const btns = Array.from(document.querySelectorAll('button, [role="button"], a'))
      .filter(b => !b.closest('#sb-qf-host') && !b.closest('[role="dialog"], .MuiDialog-root, .MuiModal-root') && !isButtonDisabled(b) && isVisible(b));
    const norm = b => String(b.textContent || '').replace(/\s+/g, ' ').trim();
    const byTop = (x, y) => x.getBoundingClientRect().top - y.getBoundingClientRect().top;
    const exact = btns.filter(b => /^חתימה$/.test(norm(b))).sort(byTop);
    let pick = exact[0] || null;
    if (!pick) {
      // tolerant variants: contains 'חתימה' (not status text like 'חתימות' / 'ממתין') or the verb 'חתום'
      const loose = btns.filter(b => {
        const t = norm(b);
        if (!t || t.length > 25 || /חתימות|ממתינ|מחכה|טרם|ללא|עקוב|התראה|דיגיטלית|שלב/.test(t)) return false;
        return /חתימה/.test(t) || /^חתום(\s|$)/.test(t);
      }).sort(byTop);
      pick = loose[0] || null;
    }
    try {
      const t = pick ? norm(pick).slice(0, 25) : '';
      if (t && t !== lastCosignLoggedText) { lastCosignLoggedText = t; apTrace('cosign:found:"' + t + '"' + (exact[0] ? ':exact' : ':loose')); }
    } catch (_) {}
    return pick;
  }
  let cosignInProgress = false;
  async function cosignPendingTicket() {
    if (cosignInProgress) return false;
    cosignInProgress = true;
    const preMeta = capturePreCosignMeta();
    try {
      const signOpen = () => document.body && (document.body.innerText.includes('חתימה דיגיטלית') ||
        Array.from(document.querySelectorAll('.MuiDialog-root canvas, [role="dialog"] canvas')).some(c => !c.closest('#sb-qf-host') && c.getBoundingClientRect().width > 20));
      apTrace('cosign:start');
      for (let att = 1; att <= 3 && !signOpen(); att++) {
        const btn = await waitForCondition(findCosignButton, att === 1 ? 2500 : 1000, 150);
        if (!btn) break;
        try { btn.scrollIntoView({ behavior: 'instant', block: 'center' }); } catch (_) {}
        await delay(150);
        apTrace('cosign:press#' + att);
        if (att === 1) safeReactClick(btn); else robustClick(btn);
        await waitForCondition(signOpen, 3000, 150);
      }
      if (!signOpen()) {
        // an acknowledge / continue gate may sit in front of the signing window (same as my own ticket)
        const st = await openSignDialogOnStep3();
        if (!st && !signOpen()) {
          apTrace('cosign:noDialog');
          showToast('לא נמצא כפתור "חתימה" או שחלון החתימה לא נפתח');
          return false;
        }
      }
      apTrace('cosign:dialogOpen');
      const ok = await finishSignatureAndSave({ forceSave: true });
      apTrace('cosign:done=' + String(ok));
      if (ok) {
        await armWatchAfterCosign(preMeta);
      }
      return ok;
    } catch (e) {
      apTrace('cosign:error');
      return false;
    } finally {
      cosignInProgress = false;
    }
  }

  async function openSignDialogOnStep3() {
    window.__SB_QF_STEP3_TRACE__ = [];
    const trace = (msg) => { window.__SB_QF_STEP3_TRACE__.push(msg); };
    trace('enter');

    const dialogState = () => {
      const t = document.body ? document.body.innerText : '';
      if (t.includes('חתימה דיגיטלית')) return 'DIALOG';
      const hasVisibleCanvas = Array.from(document.querySelectorAll('.MuiDialog-root canvas, [role="dialog"] canvas, .MuiModal-root canvas'))
        .some(c => !c.closest('#sb-qf-host') && isVisible(c) && c.getBoundingClientRect().width > 20);
      if (hasVisibleCanvas) return 'DIALOG';
      if (hasVisibleText('שמרנו את המשימה שלך')) return 'SAVED';
      return null;
    };
    const immediateInit = dialogState();
    if (immediateInit) {
      trace('init:' + immediateInit);
      return immediateInit;
    }

    const findAck = () => {
      const all = Array.from(document.querySelectorAll('p, span, label, div'))
        .filter(el => !el.closest('#sb-qf-host') && el.children.length <= 2 && el.textContent.trim().includes('קראתי והבנתי'));
      const rendered = all.filter(el => el.getClientRects().length > 0);
      const list = rendered.length ? rendered : all;
      list.sort((a, b) => a.children.length - b.children.length || a.textContent.length - b.textContent.length);
      return list.find(isVisible) || list[0] || null;
    };
    const findCb = () => {
      const p = findAck();
      let cur = p && p.parentElement;
      for (let i = 0; cur && i < 5; i++, cur = cur.parentElement) {
        const cb = cur.querySelector('input[type="checkbox"]');
        if (cb) return cb;
      }
      return Array.from(document.querySelectorAll('input[type="checkbox"]')).find(c => !c.closest('#sb-qf-host') && isVisible(c)) || null;
    };
    const findCont = () => {
      const btns = Array.from(document.querySelectorAll('button#continue, button[id="continue"], button[aria-label="continue"], button'))
        .filter(b => !b.closest('#sb-qf-host') && !b.disabled && (b.id === 'continue' || /המשך|חתימה/.test(b.textContent)));
      return btns.find(isVisible) || null;
    };
    const scrollAckIntoView = (el) => {
      if (!el) return;
      try {
        let a = el.parentElement;
        while (a && a !== document.documentElement) {
          if (a.scrollHeight > a.clientHeight + 4) {
            a.scrollTop = a.scrollHeight;
            a.dispatchEvent(new Event('scroll', { bubbles: true }));
          }
          a = a.parentElement;
        }
        window.scrollTo(0, document.documentElement.scrollHeight);
        el.scrollIntoView({ behavior: 'instant', block: 'center' });
      } catch (_) {}
    };
    const fakeNodeEv = (target) => ({ preventDefault() {}, stopPropagation() {}, target, currentTarget: target });
    const fakeCheckedEv = (target) => ({
      preventDefault() {},
      stopPropagation() {},
      target: { checked: true, value: 'on', type: 'checkbox', name: target && target.name, id: target && target.id },
      currentTarget: target
    });
    const callReact = (el, name, ev, extraArg) => {
      const rp = getReactProps(el);
      if (rp && typeof rp[name] === 'function') {
        try {
          if (extraArg !== undefined) rp[name](ev, extraArg);
          else rp[name](ev);
          return true;
        } catch (e) {
          trace('reactErr:' + String((e && e.message) || e).slice(0, 28));
          return false;
        }
      }
      return false;
    };

    // Wait specifically for Step 3 checkbox/ack to mount (not Step 1/2's #continue button)
    await waitForCondition(() => findAck() || findCb(), 5000, 120);
    // Wait for horizontal Swipper transition to bring the anchor inside the viewport
    await waitForCondition(() => {
      const a = findAck() || findCb();
      if (!a) return false;
      const r = a.getBoundingClientRect();
      return r.width > 1 && r.right > 4 && r.left < window.innerWidth - 4;
    }, 1500, 100);

    const anchor = findAck() || findCb();
    trace('mounted:ack=' + Boolean(findAck()) + ',cb=' + Boolean(findCb()));
    scrollAckIntoView(anchor);
    await delay(350);

    for (let round = 0; round < 3; round++) {
      const immediate = dialogState();
      if (immediate) {
        trace('r' + round + ':immediate:' + immediate);
        return immediate;
      }

      const p = findAck();
      let cb = findCb();
      scrollAckIntoView(p || cb);

      // Strategy 1: React onClick on ack element or up to 2 parents
      if (p && (!cb || !cb.checked || round === 0)) {
        let node = p;
        for (let lvl = 0; lvl < 3 && node; lvl++, node = node.parentElement) {
          if (callReact(node, 'onClick', fakeNodeEv(node))) {
            trace('r' + round + ':s1:lvl' + lvl);
            const res1 = await waitForCondition(dialogState, 800, 100);
            if (res1) return res1;
          }
        }
      }

      // Strategy 2: React onChange(ev, true) on checkbox or its MUI wrapper
      cb = findCb();
      if (cb && !cb.checked) {
        if (callReact(cb, 'onChange', fakeCheckedEv(cb), true)) {
          trace('r' + round + ':s2:cbOnChange');
          const res2a = await waitForCondition(dialogState, 800, 100);
          if (res2a) return res2a;
        }
        cb = findCb();
        if (cb && !cb.checked) {
          const wrap = cb.closest('.MuiCheckbox-root, .MuiFormControlLabel-root, label');
          if (wrap) {
            const calledWrap = callReact(wrap, 'onChange', fakeCheckedEv(wrap), true) || callReact(wrap, 'onClick', fakeNodeEv(wrap));
            if (calledWrap) {
              trace('r' + round + ':s2:wrapReact');
              const res2b = await waitForCondition(dialogState, 800, 100);
              if (res2b) return res2b;
            }
          }
        }
      }

      // Strategy 3: Native click on checkbox / MUI wrapper
      cb = findCb();
      if (cb && !cb.checked) {
        try { cb.click(); } catch (_) {}
        trace('r' + round + ':s3:cbClick');
        await delay(300);
        const res3a = await waitForCondition(dialogState, 800, 100);
        if (res3a) return res3a;
        cb = findCb();
        if (cb && !cb.checked) {
          const wrap = cb.closest('.MuiCheckbox-root, .MuiButtonBase-root, label') || cb;
          robustClick(wrap);
          trace('r' + round + ':s3:wrapClick');
          const res3b = await waitForCondition(dialogState, 800, 100);
          if (res3b) return res3b;
        }
      }

      // Strategy 4: Native robustClick on ack text
      cb = findCb();
      if (p && (!cb || !cb.checked)) {
        robustClick(p);
        trace('r' + round + ':s4:pRobustClick');
        const res4 = await waitForCondition(dialogState, 800, 100);
        if (res4) return res4;
      }

      // Strategy 5: Strictly visible Step 3 Continue button
      const cont = findCont();
      if (cont && !cont.disabled) {
        if (!callReact(cont, 'onClick', fakeNodeEv(cont))) {
          robustClick(cont);
        }
        trace('r' + round + ':s5:cont');
        const res5 = await waitForCondition(dialogState, 800, 100);
        if (res5) return res5;
      }

      await delay(400);
    }
    trace('done:null');
    return null;
  }

  async function executeStep3OnPage() {
    apTrace('step3:enter');
    await delay(200);
    if (hasVisibleText('שמרנו את המשימה שלך')) {
      apTrace('step3:savedEarly');
      showToast('✓ הכרטיס נשמר בעמוד "עדכונים" (ממתין לחתימת הנהג)');
      return true;
    }

    const cleanOdo = extState.quickOdometer.replace(/\D/g, '').slice(0, 6);
    if (cleanOdo && extState.selectedVehiclePlate) {
      appData.lastOdometers[extState.selectedVehiclePlate] = cleanOdo;
      saveData();
    }

    // -------------------------------------------------------------------------
    // A. Direct React 18 Fiber Engine for Real SmartBase (Step 3: Ze & Le)
    // -------------------------------------------------------------------------
    const missionCtx = findMissionContext();
    if (missionCtx || !document.getElementById('checkbox-ack-guidelines')) {
      if (cleanOdo && missionCtx && typeof missionCtx.setCurrKilometrage === 'function') {
        missionCtx.setCurrKilometrage(cleanOdo);
        await delay(120);
      }

      // In MissionSignature.js (Ze):
      // - If !requiresBriefingType: <p onClick={m}>קראתי והבנתי את ההנחיות.</p> checks the box AND sets open=true!
      // - If requiresBriefingType: button#continue ("המשך") has onClick={h} which sets open=true!
      apTrace('step3:callingOpenSign');
      const dialogState = await openSignDialogOnStep3();
      apTrace('step3:dialogState=' + String(dialogState));

      if (dialogState === 'SAVED') {
        showToast('✓ הכרטיס נשמר בעמוד "עדכונים" (ממתין לחתימת הנהג)');
        return true;
      }
      if (!dialogState) {
        showToast('לא הצלחתי לפתוח את חלון החתימה אוטומטית — סמן "קראתי והבנתי" ידנית');
        return false;
      }

      if (cleanOdo) {
        await delay(150);
        const ctxAfter = findMissionContext();
        if (ctxAfter && typeof ctxAfter.setCurrKilometrage === 'function') {
          ctxAfter.setCurrKilometrage(cleanOdo);
        }
        const odoInput = findField('odometer');
        if (odoInput && String(odoInput.value || '') !== cleanOdo) {
          const rp = getReactProps(odoInput);
          if (rp && typeof rp.onChange === 'function') {
            rp.onChange({ target: { value: cleanOdo } });
          } else {
            setNativeInputValue(odoInput, cleanOdo);
          }
        }
      }

      await finishSignatureAndSave();
      return true;
    }

    // -------------------------------------------------------------------------
    // B. DOM Fallback (for smartbase.html local demo)
    // -------------------------------------------------------------------------
    const ackEl = findField('ackCheckbox');
    if (ackEl) {
      const clickTarget = ackEl.closest('label, .MuiFormControlLabel-root, .MuiCheckbox-root') || ackEl;
      try { clickTarget.scrollIntoView({ behavior: 'instant', block: 'center' }); } catch (_) {}
      await delay(150);
      const innerInput = ackEl.tagName === 'INPUT' ? ackEl : ackEl.querySelector('input[type="checkbox"]');
      const alreadyChecked = innerInput ? innerInput.checked : ackEl.getAttribute('aria-checked') === 'true';
      if (!alreadyChecked) {
        robustClick(clickTarget);
        await delay(250);
        if (innerInput && !innerInput.checked) {
          innerInput.click();
        }
      }
    }

    let odoEl = await waitForCondition(() => {
      const txt = document.body ? document.body.innerText : '';
      if (txt.includes('חתימה דיגיטלית')) return findField('odometer') || true;
      return null;
    }, 1400, 150);

    if (!odoEl) {
      const openSignBtn = findButtonByText(['פתח חתימה', 'חתימה דיגיטלית', 'חתימה', 'אישור וחתימה', 'המשך']);
      if (openSignBtn && !openSignBtn.disabled) {
        robustClick(openSignBtn);
        odoEl = await waitForCondition(() => {
          const txt = document.body ? document.body.innerText : '';
          if (txt.includes('חתימה דיגיטלית')) return findField('odometer') || true;
          if (txt.includes('שמרנו את המשימה שלך')) return 'SAVED';
          return null;
        }, 2200, 150);
      }
    }

    if (odoEl === 'SAVED') {
      showToast('✓ הכרטיס נשמר בעמוד "עדכונים" (ממתין לחתימת הנהג)');
      return true;
    }

    if (cleanOdo) {
      await delay(150);
      const targetOdo = (odoEl && odoEl !== true) ? odoEl : findField('odometer');
      if (targetOdo) {
        setNativeInputValue(targetOdo, cleanOdo);
        targetOdo.dispatchEvent(new Event('blur', { bubbles: true }));
      }
    }

    await finishSignatureAndSave();
    return true;
  }

  // ---------------------------------------------------------------------------
  // 5C. Auto-Signature: replays the user's OWN saved signature on SmartBase's
  //     "חתימה דיגיטלית" canvas (signature_pad) and optionally presses "שמירה"
  // ---------------------------------------------------------------------------
  async function replaySignatureOnCanvas(canvas, strokes, mode) {
    try { canvas.scrollIntoView({ behavior: 'instant', block: 'center' }); } catch (_) {}
    await delay(60);
    const r = canvas.getBoundingClientRect();
    const pad = 0.1;
    const toXY = p => [
      r.left + r.width * (pad + Number(p[0]) * (1 - 2 * pad)),
      r.top + r.height * (pad + Number(p[1]) * (1 - 2 * pad))
    ];
    const usePointer = mode !== 'mouse' && typeof window.PointerEvent === 'function';
    const fire = (type, x, y, buttons) => {
      const base = {
        bubbles: true, cancelable: true, composed: true, view: window,
        clientX: x, clientY: y, screenX: x, screenY: y, button: 0, buttons
      };
      try {
        if (usePointer) {
          canvas.dispatchEvent(new PointerEvent('pointer' + type, {
            ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true,
            pressure: buttons ? 0.5 : 0, width: 1, height: 1
          }));
        } else {
          canvas.dispatchEvent(new MouseEvent('mouse' + type, base));
        }
      } catch (_) {}
    };
    for (const stroke of strokes) {
      if (!Array.isArray(stroke) || stroke.length === 0) continue;
      const rawPts = stroke.map(toXY);
      let pts = [rawPts[0]];
      let lastX = rawPts[0][0];
      let lastY = rawPts[0][1];
      for (let i = 1; i < rawPts.length - 1; i++) {
        const [px, py] = rawPts[i];
        if (Math.hypot(px - lastX, py - lastY) >= 4) {
          pts.push([px, py]);
          lastX = px;
          lastY = py;
        }
      }
      if (rawPts.length > 1) pts.push(rawPts[rawPts.length - 1]);
      if (pts.length > 22) {
        const sampled = [pts[0]];
        const step = (pts.length - 1) / 21;
        for (let k = 1; k < 21; k++) {
          sampled.push(pts[Math.round(k * step)]);
        }
        sampled.push(pts[pts.length - 1]);
        pts = sampled;
      }

      const [x0, y0] = pts[0];
      fire('down', x0, y0, 1);
      await delay(20);
      for (let i = 1; i < pts.length; i++) {
        const [x, y] = pts[i];
        fire('move', x, y, 1);
        await delay(20);
      }
      const [xl, yl] = pts[pts.length - 1];
      fire('up', xl, yl, 0);
      await delay(25);
    }
  }

  function findSignDialogSaveButton() {
    const btns = Array.from(document.querySelectorAll('.MuiDialog-root button, [role="dialog"] button'))
      .filter(b => !b.closest('#sb-qf-host'));
    return btns.find(b => b.textContent.trim() === 'שמירה והתחלת נסיעה') ||
           btns.find(b => b.textContent.trim() === 'שמירה') ||
           btns.find(b => b.textContent.includes('שמירה')) || null;
  }

  async function finishSignatureAndSave(opts) {
    const forceSave = Boolean(opts && opts.forceSave);
    const strokes = Array.isArray(appData.signature) ? appData.signature : [];
    if (strokes.length === 0) {
      showToast('✓ מולא! חתום עם האצבע ושמור (לחתימה אוטומטית — שמור חתימה ב"ניהול רשימות")');
      return false;
    }

    const canvas = await waitForCondition(() => {
      return Array.from(document.querySelectorAll('.MuiDialog-root canvas, [role="dialog"] canvas'))
        .find(c => !c.closest('#sb-qf-host') && c.getBoundingClientRect().width > 20) || null;
    }, 3000, 120);

    if (!canvas) {
      showToast('✓ מולא! חתום עם האצבע ושמור');
      return false;
    }

    await replaySignatureOnCanvas(canvas, strokes, 'pointer');
    await delay(300);

    let saveBtn = findSignDialogSaveButton();
    if (saveBtn && saveBtn.disabled) {
      // Older signature_pad builds listen to mouse events only
      await replaySignatureOnCanvas(canvas, strokes, 'mouse');
      await delay(300);
      saveBtn = findSignDialogSaveButton();
    }

    if (!saveBtn || saveBtn.disabled) {
      showToast('✓ מולא ונחתם — בדוק ולחץ "שמירה"');
      return false;
    }

    if (isSandboxMode()) {
      highlightPageEl(saveBtn);
      showToast('🛡️ מצב בדיקה: נחתם בהצלחה! נעצר לפני שליחה לשרת.');
      return true;
    }

    if (appData.autoSaveSign || forceSave) {
      safeReactClick(saveBtn);
      showToast('✓ הכרטיס נחתם ונשמר — נסיעה טובה!');
      if (!forceSave && !isAutopilotRunning && appData.autoOpenTicketAfterSave !== false) {
        postSubmitOpenPendingTicket().catch(() => {});
      }
      return true;
    }

    highlightPageEl(saveBtn);
    showToast('✓ מולא ונחתם — לחץ "שמירה" לסיום');
    return true;
  }

  // ---------------------------------------------------------------------------
  // 5D. Post-Ticket Auto-Flow, Crew WhatsApp Share, 10s Watcher & Live Trip HUD
  // ---------------------------------------------------------------------------
  function getSignWatchState() {
    try {
      const raw = storageGet(SIGN_WATCH_KEY);
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      return parsed && typeof parsed === 'object' ? parsed : { active: false };
    } catch (_) {
      return { active: false };
    }
  }

  function setSignWatchState(state) {
    try {
      storageSet(SIGN_WATCH_KEY, JSON.stringify(state || { active: false }));
    } catch (_) {}
  }

  function isYesArrivedText(txt) {
    return /כן[,]?\s*הגעתי/.test(String(txt || '').trim());
  }

  function escapeRegExp(str) {
    return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function extractTicketIdFromUrl(url) {
    const m = String(url || '').match(/#\/(?:task|ticket|mission|workcard)\/(\d{3,12})/i);
    return m ? m[1] : '';
  }

  function isButtonDisabled(el) {
    if (!el) return true;
    if (el.disabled) return true;
    if (el.getAttribute('aria-disabled') === 'true') return true;
    if (el.classList && el.classList.contains('Mui-disabled')) return true;
    return false;
  }

  function isDisplayedInDom(el) {
    if (!el || el.nodeType !== 1 || el.closest('#sb-qf-host')) return false;
    if (el.closest('[aria-hidden="true"], [hidden]')) return false;
    const st = window.getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 1 || r.height <= 1) return false;
    let p = el.parentElement;
    while (p && p !== document.body && p !== document.documentElement) {
      const ps = window.getComputedStyle(p);
      if (ps.display === 'none' || ps.visibility === 'hidden' || parseFloat(ps.opacity) === 0) return false;
      if ((ps.overflowY === 'hidden' || ps.overflow === 'hidden') && p.getBoundingClientRect().height === 0) {
        return false;
      }
      p = p.parentElement;
    }
    return true;
  }

  function looksLikeWholeTicketCard(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.matches && el.matches('[data-sim-ticket-card], .MuiCard-root, .MuiPaper-root, article, li')) return true;
    const txt = String(el.textContent || '').replace(/\s+/g, ' ').trim();
    if (txt.length > 90) return true;
    if (/מסלול הנסיעה|צוות משימה|פרטי הרכב|שעת התחלה|שם הנהג/.test(txt)) return true;
    return false;
  }

  function isClickableArrivalTarget(el, includeDisabled = false) {
    if (!el || el.nodeType !== 1 || el === document.body || el === document.documentElement) return false;
    if (el.closest('#sb-qf-host')) return false;
    if (!includeDisabled && isButtonDisabled(el)) return false;
    const tag = el.tagName;
    if (tag === 'BUTTON' || tag === 'A') return true;
    if (el.getAttribute('role') === 'button') return true;
    if (getReactOnClick(el) || typeof el.onclick === 'function') return true;
    return false;
  }

  function findClosestClickableArrivalEl(el, includeDisabled = false) {
    let cur = el;
    for (let depth = 0; cur && depth <= 6 && cur !== document.body && cur !== document.documentElement; depth++, cur = cur.parentElement) {
      if (cur.closest && cur.closest('#sb-qf-host')) return null;
      if (depth > 0 && looksLikeWholeTicketCard(cur)) return null;
      if (isClickableArrivalTarget(cur, includeDisabled) && !looksLikeWholeTicketCard(cur)) {
        return cur;
      }
    }
    return null;
  }

  function collectYesArrivedCandidates(root, opts) {
    const scope = root || document;
    const includeDisabled = Boolean(opts && opts.includeDisabled);
    const skipTags = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'PATH', 'INPUT', 'TEXTAREA', 'SELECT']);
    const all = Array.from(scope.querySelectorAll('*'));
    const seen = new Set();
    const candidates = [];

    for (let i = 0; i < all.length; i++) {
      const el = all[i];
      if (!el || skipTags.has(el.tagName)) continue;
      if (el.closest('#sb-qf-host')) continue;
      if (!isYesArrivedText(el.textContent)) continue;

      // Only start from the deepest element(s) whose text contains "כן, הגעתי"
      const hasMatchingChild = Array.from(el.children).some(ch => !skipTags.has(ch.tagName) && isYesArrivedText(ch.textContent));
      if (hasMatchingChild) continue;
      if (!isDisplayedInDom(el)) continue;

      // Ignore checkbox/radio labels (e.g. simulator toggle mentioning "כן, הגעתי") and toast alerts
      const encLabel = el.closest('label');
      if (encLabel && encLabel.querySelector('input[type="checkbox"], input[type="radio"]')) continue;
      if (el.closest('.MuiSnackbar-root, #toast')) continue;

      const clickable = findClosestClickableArrivalEl(el, includeDisabled);
      if (clickable && isDisplayedInDom(clickable) && !seen.has(clickable)) {
        seen.add(clickable);
        candidates.push(clickable);
      }
    }
    return candidates;
  }

  function extractFiberTicketId(el) {
    try {
      let f = getReactFiber(el);
      for (let d = 0; f && d < 10; d++, f = f.return) {
        const props = f.memoizedProps;
        if (!props || typeof props !== 'object') continue;
        const objs = [props, props.mission, props.task, props.ticket, props.item, props.row, props.data];
        for (let i = 0; i < objs.length; i++) {
          const o = objs[i];
          if (!o || typeof o !== 'object') continue;
          const rawId = o.ticketId ?? o.tripId ?? o.requestId;
          if (rawId !== undefined && rawId !== null && /^\d{3,12}$/.test(String(rawId).trim())) {
            return String(rawId).trim();
          }
        }
      }
    } catch (_) {}
    return '';
  }

  function extractCardTicketId(card, btn) {
    if (!card) return btn ? extractFiberTicketId(btn) : '';
    const simAttr = card.getAttribute && card.getAttribute('data-sim-ticket-card');
    if (simAttr && /^\d{3,12}$/.test(simAttr.trim())) return simAttr.trim();
    if (btn) {
      const btnSimId = btn.getAttribute && btn.getAttribute('data-sim-yes-arrived');
      if (btnSimId && /^\d{3,12}$/.test(btnSimId.trim())) return btnSimId.trim();
    }
    const link = card.querySelector && card.querySelector('a[href*="/task/"], a[href*="/ticket/"], a[href*="/mission/"]');
    if (link) {
      const linkId = extractTicketIdFromUrl(link.getAttribute('href'));
      if (linkId) return linkId;
    }
    const txt = String(card.innerText || card.textContent || '');
    const idM = txt.match(/מס['\u05F3״]?\s*נסיעה\s*[-–:]?\s*(\d{3,12})/) || txt.match(/נסיעה\s*#?\s*(\d{3,12})/);
    if (idM) return idM[1];
    return extractFiberTicketId(card) || (btn ? extractFiberTicketId(btn) : '');
  }

  function findEnclosingTicketCard(el, allCandidates) {
    if (!el) return null;
    const others = (allCandidates || []).filter(c => c && c !== el);
    const containsOther = node => others.some(o => node.contains(o));
    const hasMultipleTickets = node => ((node.textContent || '').match(/נסיעה\s+\d{3,12}/g) || []).length > 1;

    const directCard = el.closest('[data-sim-ticket-card], .MuiCard-root, .MuiPaper-root, article, li');
    if (directCard && !directCard.closest('#sb-qf-host') && !containsOther(directCard) && !hasMultipleTickets(directCard)) {
      return directCard;
    }

    let best = null;
    let cur = el.parentElement;
    for (let d = 0; cur && d < 8 && cur !== document.body && cur !== document.documentElement; d++, cur = cur.parentElement) {
      if (cur.closest && cur.closest('#sb-qf-host')) break;
      if (containsOther(cur) || hasMultipleTickets(cur)) break;
      const t = cur.textContent || '';
      if (t.length > 1500) break;
      if (/נסיעה|מסלול|נהג|תאריך/.test(t)) {
        best = cur;
      } else if (!best) {
        const r = cur.getBoundingClientRect();
        if (r.height >= 45 && r.height <= 600) best = cur;
      }
    }
    return best;
  }

  function extractRouteTokens(route) {
    const raw = String(route || '').trim();
    if (!raw || raw === 'כרטיס עבודה' || raw === 'כרטיס עבודה פעיל') return [];
    const cleaned = raw
      .replace(/מסלול הנסיעה\s*[-–:]?\s*/g, '')
      .replace(/^נסיעה ל\s*/, '')
      .trim();
    return cleaned
      .split(/[◄←→\-–,/|]+/)
      .map(s => normHeb(s))
      .filter(s => s.length >= 2 && s !== 'נסיעה' && s !== 'כרטיס עבודה');
  }

  function scoreCardMatch(card, targetInfo, btn) {
    const targetId = String((targetInfo && (targetInfo.ticketId || extractTicketIdFromUrl(targetInfo.ticketUrl))) || '').trim();
    const targetRoute = String((targetInfo && targetInfo.route) || '').trim();
    const targetPlate = String((targetInfo && targetInfo.plate) || '').replace(/\D/g, '');

    const cardText = String((card && (card.innerText || card.textContent)) || '');
    const normCardText = normHeb(cardText);
    const cardId = extractCardTicketId(card, btn);

    if (targetId) {
      if (cardId && cardId === targetId) return { matched: true, wrongId: false, score: 100, matchMethod: 'ticketId' };
      const idRe = new RegExp(`(?:^|\\D)${escapeRegExp(targetId)}(?:\\D|$)`);
      if (idRe.test(cardText)) return { matched: true, wrongId: false, score: 95, matchMethod: 'ticketId' };
      if (cardId && cardId !== targetId) return { matched: false, wrongId: true, score: -1, matchMethod: 'none' };
      if (card === document.body) {
        const hashTid = extractTicketIdFromUrl(location.hash);
        if (hashTid === targetId) return { matched: true, wrongId: false, score: 95, matchMethod: 'ticketId' };
        if (hashTid && hashTid !== targetId) return { matched: false, wrongId: true, score: -1, matchMethod: 'none' };
      }
    }

    let score = 0;
    let routeMatched = false;
    let plateMatched = false;
    const tokens = extractRouteTokens(targetRoute);
    if (tokens.length > 0) {
      let matchedTokens = 0;
      for (let i = 0; i < tokens.length; i++) {
        if (normCardText.includes(tokens[i])) matchedTokens++;
      }
      if (matchedTokens === tokens.length) {
        score += 50 + matchedTokens * 5;
        routeMatched = true;
      } else if (matchedTokens > 0) {
        score += matchedTokens * 10;
        if (score >= 25) routeMatched = true;
      }
    }

    if (targetPlate) {
      const plateRe = new RegExp(`(?:^|\\D)${escapeRegExp(targetPlate)}(?:\\D|$)`);
      if (plateRe.test(cardText)) {
        score += 25;
        plateMatched = true;
      }
    }

    const matched = score >= 25;
    const matchMethod = matched ? (routeMatched ? 'route' : (plateMatched ? 'plate' : 'none')) : 'none';
    return { matched, wrongId: false, score, matchMethod };
  }

  function findYesArrivedCandidate(targetInfo, opts) {
    const candidates = collectYesArrivedCandidates(document, opts);
    if (candidates.length === 0) {
      return { btn: null, reason: 'not_found', candidatesCount: 0, matchMethod: 'none' };
    }

    let effTarget = targetInfo;
    if (!effTarget) {
      try {
        const trip = getLiveTripState();
        if (trip && trip.active) {
          effTarget = {
            ticketId: trip.ticketId || extractTicketIdFromUrl(trip.ticketUrl),
            route: trip.route || '',
            plate: trip.plate || '',
            ticketUrl: trip.ticketUrl || '',
            strict: false
          };
        }
      } catch (_) {}
    }

    const strict = Boolean(effTarget && effTarget.strict);
    const hasTargetCriteria = Boolean(
      effTarget &&
      (effTarget.ticketId || extractTicketIdFromUrl(effTarget.ticketUrl) || extractRouteTokens(effTarget.route).length > 0 || effTarget.plate)
    );

    if (candidates.length === 1) {
      const onlyBtn = candidates[0];
      if (hasTargetCriteria) {
        const card = findEnclosingTicketCard(onlyBtn, candidates) || document.body;
        const res = scoreCardMatch(card, effTarget, onlyBtn);
        if (strict && (res.wrongId || !res.matched)) {
          return { btn: null, reason: 'wrong_ticket', candidatesCount: 1, matchMethod: 'none' };
        }
        return { btn: onlyBtn, reason: 'ok', candidatesCount: 1, matchMethod: res.matched ? res.matchMethod : 'single-card' };
      }
      if (strict && effTarget && effTarget.requireMatch) {
        return { btn: null, reason: 'ambiguous', candidatesCount: 1, matchMethod: 'none' };
      }
      return { btn: onlyBtn, reason: 'ok', candidatesCount: 1, matchMethod: 'single-card' };
    }

    // Multiple "כן, הגעתי" buttons visible (e.g. multiple active tickets on the list)
    if (!hasTargetCriteria) {
      if (strict) {
        return { btn: null, reason: 'ambiguous', candidatesCount: candidates.length, matchMethod: 'none' };
      }
      return { btn: candidates[0], reason: 'ok', candidatesCount: candidates.length, matchMethod: 'none' };
    }

    const scored = candidates.map(btn => {
      const card = findEnclosingTicketCard(btn, candidates);
      const res = scoreCardMatch(card, effTarget, btn);
      return { btn, card, ...res };
    });

    const matches = scored.filter(s => s.matched && !s.wrongId).sort((a, b) => b.score - a.score);
    if (matches.length === 1) {
      return { btn: matches[0].btn, reason: 'ok', candidatesCount: candidates.length, matchMethod: matches[0].matchMethod || 'none' };
    }
    if (matches.length > 1 && matches[0].score > matches[1].score) {
      return { btn: matches[0].btn, reason: 'ok', candidatesCount: candidates.length, matchMethod: matches[0].matchMethod || 'none' };
    }

    if (!strict) {
      return { btn: candidates[0], reason: 'ok', candidatesCount: candidates.length, matchMethod: 'none' };
    }

    // Never pick a different / ambiguous ticket when multiple active tickets exist
    const allWrongId = scored.every(s => s.wrongId);
    return { btn: null, reason: allWrongId ? 'wrong_ticket' : 'ambiguous', candidatesCount: candidates.length, matchMethod: 'none' };
  }

  function findYesArrivedButton(targetInfo) {
    return findYesArrivedCandidate(targetInfo).btn;
  }

  const FINISHED_TICKET_TEXT_RE = /הסתיי[םמ]|הושל[םמ]|נסגר|סגור|בוטל|ק["״׳']?מ\s*(סופי|ב?סיום)/;
  const PENDING_STATUS_TEXT_RE = /בהמתנה|ממתי(?:ן|נה|נים|נות)(?:\s+ל(?:חתימ|אישור|צוות|נהג|מפקד))?|מחכה\s+ל(?:חתימ|אישור|צוות|נהג|מפקד)|טרם\s+(?:נחתם|חתם|חתום|אושר)|לא\s+(?:נחתם|חתם|חתום)|נדרשת\s+חתימה|ללא\s+חתימה/;
  const END_KM_TEXT_RE = /ק["״׳']?מ\s*(סופי|ב?סיום)\s*[-–:]?\s*\d/;
  // The 3-stage status stepper (ממתינה לאישור / בנסיעה / הסתיימה) shows ALL its stage labels as
  // text even on a pending card. When two or more stage labels appear together, strip them so the
  // finished-word filter never mistakes a pending card's stepper for a finished status. A card
  // that is genuinely finished shows a single status word (no label cluster), so it is unaffected.
  function stripStepperStageLabels(txt) {
    const s = String(txt || '');
    let hits = 0;
    if (/ממתינה\s+לאישור/.test(s)) hits++;
    if (/בנסיעה/.test(s)) hits++;
    if (/הסתיימה|הושלמה|בוטלה/.test(s)) hits++;
    if (hits < 2) return s;
    return s.replace(/ממתינה\s+לאישור|הסתיימה|הושלמה|בוטלה/g, ' ');
  }

  function extractRouteFromCardText(txt) {
    const s = String(txt || '');
    const rtM = s.match(/מסלול הנסיעה\s*[-–:]\s*([^\n]+)/) || s.match(/נסיעה\s+ל([^\n]+)/);
    return rtM ? rtM[1].trim() : '';
  }

  function detectRequestsListTicketState() {
    const hash = String(location.hash || '');
    const isTicket = extractOpenTicketMeta().isTicketPage;
    const onList = /\/home\/requests|\/requests|\/missions|\/actions/i.test(hash) ||
      (!isTicket && (hasVisibleText('עדכונים') || hasVisibleText('הפעולות שלי') || hasVisibleText('המשימות שלי')));
    if (!onList) return { onList: false, hasYesArrived: false, hasPending: false, route: '', ticketId: '' };

    const yesBtn = findYesArrivedButton({ strict: false });
    let route = '';
    let ticketId = '';
    if (yesBtn) {
      const card = findEnclosingTicketCard(yesBtn, [yesBtn]) || yesBtn.parentElement;
      if (card) {
        const t = card.innerText || card.textContent || '';
        ticketId = extractCardTicketId(card, yesBtn);
        route = extractRouteFromCardText(t);
      }
    }
    const bodyTxt = document.body ? document.body.innerText : '';
    const pendingCard = findFirstPendingTicketCard();
    const hasCosign = typeof findCosignButton === 'function' && Boolean(findCosignButton());
    const hasPending = Boolean(pendingCard) || PENDING_STATUS_TEXT_RE.test(bodyTxt) || hasCosign;
    if (!ticketId && pendingCard) {
      ticketId = extractCardTicketId(pendingCard, pendingCard);
    }
    if (!route && pendingCard) {
      route = extractRouteFromCardText(pendingCard.innerText || pendingCard.textContent || '');
    }
    return { onList: true, hasYesArrived: Boolean(yesBtn), hasPending, route, ticketId };
  }

  function findFirstPendingTicketCard() {
    const candidates = [];
    const seen = new Set();
    const addCandidate = (el) => {
      if (!el || seen.has(el)) return;
      if (el.closest('#sb-qf-host') || !isVisible(el)) return;
      const t = String(el.textContent || '');
      if (isYesArrivedText(t)) return;
      const r = el.getBoundingClientRect();
      if (r.height < 45 || r.height > 650 || r.width < 160) return;
      seen.add(el);
      candidates.push(el);
    };

    // Priority source: if a visible co-signature ("חתימה") button exists on the list, its enclosing card IS pending.
    try {
      const cosignBtn = findCosignButton();
      if (cosignBtn) {
        const cosignCard = findEnclosingTicketCard(cosignBtn, [cosignBtn]);
        if (cosignCard) addCandidate(cosignCard);
      }
    } catch (_) {}

    const allEls = Array.from(document.querySelectorAll('[data-sim-ticket-card], .MuiCard-root, .MuiPaper-root, [role="button"], article, li, div'));
    for (let i = 0; i < allEls.length; i++) {
      const el = allEls[i];
      if (el.closest('#sb-qf-host') || !isVisible(el)) continue;
      const t = String(el.textContent || '');
      if (!/נסיעה|מסלול|כרטיס\s*עבודה|משימה|מס['\u05F3״]?\s*רכב|נהג/.test(t)) continue;
      if (!PENDING_STATUS_TEXT_RE.test(t)) continue;
      addCandidate(el);
    }

    if (candidates.length === 0) return null;
    // Never pick an outer wrapper that contains another matching card (prevents mixing a pending card with an older finished card).
    const leafCards = candidates.filter(el => !candidates.some(other => other !== el && el.contains(other)));
    const nonMulti = leafCards.filter(el => ((el.textContent || '').match(/נסיעה\s+(?:\d+|ל)/g) || []).length <= 1);
    let pool = nonMulti.length > 0 ? nonMulti : leafCards;
    // Skip finished cards when a non-finished pending card exists.
    const activePending = pool.filter(el => !FINISHED_TICKET_TEXT_RE.test(stripStepperStageLabels(String(el.innerText || el.textContent || ''))));
    if (activePending.length > 0) pool = activePending;

    pool.sort((a, b) => {
      const topDiff = a.getBoundingClientRect().top - b.getBoundingClientRect().top;
      if (Math.abs(topDiff) > 20) return topDiff;
      return (a.textContent || '').length - (b.textContent || '').length;
    });
    return pool[0] || null;
  }

  async function postSubmitOpenPendingTicket() {
    showToast('⏳ ממתין לאישור פתיחת הכרטיס...');

    // 1. Click "אישור" / "המשך" / "לעמוד הפעולות שלי" on post-submit confirmation popup if shown
    const confirmBtn = await waitForCondition(() => {
      const bodyTxt = document.body ? document.body.innerText : '';
      if (bodyTxt.includes('משהו השתבש')) return null;
      const dialogs = Array.from(document.querySelectorAll('.MuiDialog-root, [role="dialog"], #opened-confirm-modal'))
        .filter(d => !d.closest('#sb-qf-host') && isVisible(d));
      for (const dlg of dialogs) {
        const txt = dlg.textContent || '';
        if (txt.includes('נפתח') || txt.includes('שמרנו') || txt.includes('הצלחה') || txt.includes('עדכונים')) {
          const btn = Array.from(dlg.querySelectorAll('button')).find(b => isVisible(b) && /אישור|המשך|סגור|לעדכונים|אוקיי|לעמוד הפעולות שלי/.test(b.textContent));
          if (btn) return btn;
        }
      }
      const allBtns = Array.from(document.querySelectorAll('button')).filter(b => !b.closest('#sb-qf-host') && isVisible(b));
      if (bodyTxt.includes('שמרנו את המשימה') || bodyTxt.includes('הכרטיס נפתח') || bodyTxt.includes('הצלחה')) {
        return allBtns.find(b => /^(אישור|המשך|לעדכונים|סגור|לעמוד הפעולות שלי)$/.test(b.textContent.trim())) || null;
      }
      return null;
    }, 6500, 150);

    if (confirmBtn) {
      safeReactClick(confirmBtn);
      await delay(350);
    }

    // 2. Wait for "עדכונים" list (or jump to #/home/requests if still stuck)
    let onList = await waitForCondition(() => {
      return Boolean(findFirstPendingTicketCard()) || hasVisibleText('עדכונים') || location.hash.includes('/home/requests');
    }, 4500, 150);

    if (!onList && (location.hostname.includes('smartbase') || location.hash.startsWith('#/'))) {
      window.location.hash = '#/home/requests';
      onList = await waitForCondition(() => Boolean(findFirstPendingTicketCard()) || hasVisibleText('עדכונים'), 4500, 150);
    }

    // 3. Click first card marked "בהמתנה"
    const pendingCard = await waitForCondition(findFirstPendingTicketCard, 5500, 160);
    if (!pendingCard) {
      if (/smartbase\.digital\.idf\.il/i.test(location.hostname) &&
          window.AndroidTrip &&
          typeof window.AndroidTrip.startSignWatch === 'function') {
        const listInfo = detectRequestsListTicketState();
        startPendingSignWatcher({
          ticketId: window.__SB_QF_LAST_CREATED_TICKET_ID__ || listInfo.ticketId || '',
          plate: extState.selectedVehiclePlate || '',
          route: listInfo.route || ((extState.quickOrigin && extState.quickDest) ? `${extState.quickOrigin} ◄ ${extState.quickDest}` : 'כרטיס עבודה'),
          startOdo: Number((extState.quickOdometer || '0').replace(/\D/g, '') || 0),
          ticketUrl: window.__SB_QF_LAST_CREATED_TICKET_ID__
            ? `${location.origin}/#/task/${window.__SB_QF_LAST_CREATED_TICKET_ID__}`
            : `${location.origin}/#/home/requests`
        });
        return true;
      }
      showToast('לא נמצא כרטיס "בהמתנה" ברשימה — פתח ידנית למעקב');
      return false;
    }

    highlightPageEl(pendingCard);
    await delay(180);
    safeReactClick(pendingCard);

    // 4. Wait for ticket detail screen & start sign watcher
    const arrivedDetail = await waitForCondition(() => {
      const txt = document.body ? document.body.innerText : '';
      return txt.includes('צוות משימה') || txt.includes('סטטוס הבקשה') || txt.includes('פרטי הרכב');
    }, 5500, 160);

    if (arrivedDetail) {
      await delay(250);
      scrapeOpenTicketNamesAndOdometer();
      startPendingSignWatcher();
      return true;
    }
    return false;
  }

  function extractOpenTicketMeta() {
    const txt = document.body ? document.body.innerText : '';
    const isTicketPage = txt.includes('צוות משימה') || txt.includes('סטטוס הבקשה') || txt.includes('פרטי הרכב');
    if (!isTicketPage) {
      return { isTicketPage: false, isFinished: false, hasYesArrived: false, isPending: false, route: '', plate: '', startOdo: 0, ticketId: '' };
    }
    const yesBtn = findYesArrivedButton({ strict: false });
    const hasEndOdoText = /ק["״׳']?מ\s*(סופי|ב?סיום)\s*[-–:]?\s*\d+/.test(txt);
    const stepper = detectOpenTicketStepperState(txt);
    const nonStepperTxt = stepper.textOutsideStepper;
    // Pending evidence is computed first and vetoes a "closed/finished" verdict, as the pre-stepper
    // code did: a card that still shows pending status text or a sign button is never finished.
    const hasPendingBadge =
      stepper.status === 'pending' ||
      PENDING_STATUS_TEXT_RE.test(nonStepperTxt) ||
      (typeof findCosignButton === 'function' && Boolean(findCosignButton()));
    const hasClosedStatus = !yesBtn && !hasPendingBadge && (
      stepper.status === 'finished' ||
      /(?:הסתיימה|הושלמה|נסגרה|סגורה|בוטלה)/.test(nonStepperTxt)
    );
    const isFinished = hasEndOdoText || hasClosedStatus || (!yesBtn && !hasPendingBadge && stepper.status !== 'active' && /סיום\s*\d{1,2}:\d{2}/.test(txt));

    const headerEl = Array.from(document.querySelectorAll('h1, h2, header'))
      .find(el => !el.closest('#sb-qf-host') && isVisible(el) && el.textContent.includes('נסיעה ל'));
    const titleMatch = headerEl ? headerEl.textContent.match(/נסיעה ל([^\n]+)/) : null;
    const plateMatch = txt.match(/מספר רכב\s*צ?-?\s*(\d{4,9})/);
    const odoStartMatch = txt.match(/ק"מ התחלתי\s*(\d{1,7})/);
    const idMatch = txt.match(/מס['\u05F3״]?\s*נסיעה\s*[-–:]?\s*(\d{4,10})/);
    const hashId = extractTicketIdFromUrl(location.hash);

    return {
      isTicketPage: true,
      isFinished,
      hasYesArrived: Boolean(yesBtn),
      isPending: hasPendingBadge && !yesBtn && !isFinished,
      route: titleMatch ? `נסיעה ל${titleMatch[1].trim()}` : (extState.quickOrigin && extState.quickDest ? `${extState.quickOrigin} ◄ ${extState.quickDest}` : 'כרטיס עבודה'),
      plate: plateMatch ? plateMatch[1] : (extState.selectedVehiclePlate || ''),
      startOdo: odoStartMatch ? Number(odoStartMatch[1]) : Number((extState.quickOdometer || '0').replace(/\D/g, '') || 0),
      ticketId: (idMatch ? idMatch[1] : '') || hashId
    };
  }

  function detectOpenTicketStepperState(fullText) {
    const fallback = { hasStepper: false, status: null, textOutsideStepper: String(fullText || '') };
    try {
      if (!document || !document.body) return fallback;
      const isStepStageText = (t) => {
        const s = String(t || '');
        let hits = 0;
        if (/ממתינה לאישור/.test(s)) hits++;
        if (/בנסיעה/.test(s)) hits++;
        if (/הסתיימה|הושלמה|בוטלה/.test(s)) hits++;
        return hits;
      };

      let stepperEl = null;
      const muiSteppers = Array.from(document.querySelectorAll('.MuiStepper-root'))
        .filter(el => !el.closest('#sb-qf-host') && isVisible(el) && isStepStageText(el.innerText || el.textContent) >= 2);
      if (muiSteppers.length > 0) {
        stepperEl = muiSteppers[0];
      } else {
        const all = Array.from(document.querySelectorAll('*'))
          .filter(el => {
            if (!el || el.closest('#sb-qf-host') || !isVisible(el)) return false;
            const t = String(el.innerText || el.textContent || '');
            return t.length <= 500 && /ממתינה לאישור/.test(t) && /(?:הסתיימה|הושלמה|בוטלה)/.test(t);
          });
        if (all.length > 0) {
          const leaves = all.filter(el => !all.some(other => other !== el && el.contains(other)));
          leaves.sort((a, b) => String(a.innerText || a.textContent || '').length - String(b.innerText || b.textContent || '').length);
          stepperEl = leaves[0] || null;
        }
      }

      if (!stepperEl) return fallback;

      const stageOf = (t) => {
        const s = String(t || '');
        const p = /ממתינה לאישור/.test(s);
        const a = /בנסיעה/.test(s);
        const f = /הסתיימה|הושלמה|בוטלה/.test(s);
        if ((p ? 1 : 0) + (a ? 1 : 0) + (f ? 1 : 0) !== 1) return null;
        if (f) return 'finished';
        if (a) return 'active';
        return 'pending';
      };

      let stepEls = Array.from(stepperEl.querySelectorAll('.MuiStep-root')).filter(el => isVisible(el));
      if (stepEls.length < 2) {
        const found = [];
        const descendants = Array.from(stepperEl.querySelectorAll('*')).filter(el => isVisible(el));
        for (let i = 0; i < descendants.length; i++) {
          const el = descendants[i];
          const st = stageOf(el.innerText || el.textContent);
          if (!st) continue;
          const hasMatchingChild = Array.from(el.children || []).some(ch => stageOf(ch.innerText || ch.textContent) === st);
          if (hasMatchingChild) continue;
          let wrap = el;
          while (wrap.parentElement && wrap.parentElement !== stepperEl) {
            if (stageOf(wrap.parentElement.innerText || wrap.parentElement.textContent) === st) {
              wrap = wrap.parentElement;
            } else {
              break;
            }
          }
          if (!found.includes(wrap)) found.push(wrap);
        }
        stepEls = found;
      }

      const inspectStep = (stepEl) => {
        const nodes = [stepEl, ...Array.from(stepEl.querySelectorAll('*'))];
        let hasDisabled = false;
        let isActive = false;
        let isCompleted = false;
        for (let i = 0; i < nodes.length; i++) {
          const n = nodes[i];
          const cls = String(n.className || '');
          const ariaCur = n.getAttribute ? String(n.getAttribute('aria-current') || '') : '';
          const ariaSel = n.getAttribute ? String(n.getAttribute('aria-selected') || '') : '';
          const ariaDis = n.getAttribute ? String(n.getAttribute('aria-disabled') || '') : '';
          const dActive = n.getAttribute ? String(n.getAttribute('data-active') || n.getAttribute('data-current') || '') : '';
          const dState = n.getAttribute ? String(n.getAttribute('data-state') || n.getAttribute('data-status') || '') : '';
          const dComp = n.getAttribute ? String(n.getAttribute('data-completed') || '') : '';
          const testId = n.getAttribute ? String(n.getAttribute('data-testid') || '') : '';

          if (ariaDis === 'true' || /(?:^|\s)(?:Mui-disabled|disabled|bg-slate-200|text-slate-400)(?:\s|$)/i.test(cls)) {
            hasDisabled = true;
          }
          if (
            ariaCur === 'step' || ariaCur === 'true' || ariaSel === 'true' ||
            dActive === 'true' || dState === 'active' ||
            /(?:^|\s)(?:Mui-active|is-active|step-active|active|current|bg-\[#5b4ce6\]|bg-emerald-500|bg-emerald-600|bg-green-500|bg-green-600)(?:\s|$)/i.test(cls)
          ) {
            isActive = true;
          }
          if (
            dComp === 'true' || dState === 'completed' ||
            /(?:^|\s)(?:Mui-completed|is-completed|step-completed|completed)(?:\s|$)/i.test(cls) ||
            /Check(?:Circle)?Icon/i.test(testId)
          ) {
            isCompleted = true;
          }
          if ((n.children ? n.children.length === 0 : true) && /^[✓✔✅]$/.test(String(n.textContent || '').trim())) {
            isCompleted = true;
          }
        }
        if (hasDisabled && !isActive) isCompleted = false;
        return { stage: stageOf(stepEl.innerText || stepEl.textContent), isActive, isCompleted };
      };

      const steps = {};
      for (let i = 0; i < stepEls.length; i++) {
        const info = inspectStep(stepEls[i]);
        if (info.stage) steps[info.stage] = info;
      }

      let status = 'unknown';
      const p = steps.pending;
      const a = steps.active;
      const f = steps.finished;
      // An explicitly ACTIVE stage wins over any completion inferred for a later stage:
      // future steps are only "completed" by inference when they lack a disabled marker,
      // so a pending card whose later stages carry no marker must not read as finished.
      if (f && f.isActive) {
        status = 'finished';
      } else if (p && p.isActive) {
        status = 'pending';
      } else if (a && a.isActive) {
        status = 'active';
      } else if (f && f.isCompleted) {
        status = 'finished';
      } else if (a && a.isCompleted && (!f || (!f.isActive && !f.isCompleted))) {
        status = 'active';
      } else if (p && p.isCompleted && (!a || (!a.isActive && !a.isCompleted)) && (!f || (!f.isActive && !f.isCompleted))) {
        status = 'pending';
      }

      let textOutsideStepper = String(fullText || '');
      if (stepEls.length > 0) {
        for (let i = 0; i < stepEls.length; i++) {
          const stTxt = String(stepEls[i].innerText || stepEls[i].textContent || '').trim();
          if (stTxt) textOutsideStepper = textOutsideStepper.replace(stTxt, ' ');
        }
      } else {
        const rawStepperTxt = String(stepperEl.innerText || stepperEl.textContent || '').trim();
        if (rawStepperTxt) {
          const cleaned = rawStepperTxt.replace(/ממתינה לאישור|בנסיעה|הסתיימה|הושלמה|בוטלה/g, ' ');
          textOutsideStepper = textOutsideStepper.replace(rawStepperTxt, cleaned);
        }
      }

      return { hasStepper: true, status, textOutsideStepper };
    } catch (_) {
      return fallback;
    }
  }

  function scanFiberForPhone(el) {
    try {
      let f = getReactFiber(el);
      for (let d = 0; f && d < 14; d++, f = f.return) {
        const objs = [f.memoizedProps, f.memoizedState];
        for (const obj of objs) {
          if (!obj || typeof obj !== 'object') continue;
          const json = JSON.stringify(obj, (k, v) => (k === 'children' || k === 'return' || k === 'stateNode' || typeof v === 'function') ? undefined : v);
          if (json) {
            const m = json.match(/(?:\+?972|0)5\d[\s-]?\d{3}[\s-]?\d{4}/);
            if (m) {
              const p = normalizeIlPhone(m[0]);
              if (p) return p;
            }
          }
        }
      }
    } catch (_) {}
    return '';
  }

  function extractCrewFromOpenTicket() {
    const roles = ['נהג', 'מפקד משלח', 'מפקד משימה', 'מפקד לילה'];
    const crew = [];

    const addOrMergeMember = (name, role, phone) => {
      const cleanName = String(name || role || 'חבר צוות').replace(/\s+/g, ' ').trim();
      const cleanRole = String(role || 'צוות').trim();
      const cleanPhone = String(phone || '').trim();

      if (cleanPhone) {
        const byPhone = crew.find(c => c.phone === cleanPhone);
        if (byPhone) {
          if (cleanRole && !byPhone.role.includes(cleanRole)) {
            byPhone.role = byPhone.role ? `${byPhone.role}, ${cleanRole}` : cleanRole;
          }
          if ((!byPhone.name || roles.includes(byPhone.name)) && cleanName && !roles.includes(cleanName)) {
            byPhone.name = cleanName;
          }
          return;
        }
      }
      const dup = crew.find(c => c.name === cleanName && c.role === cleanRole);
      if (!dup) crew.push({ name: cleanName, role: cleanRole, phone: cleanPhone });
    };

    // 1. Primary strategy: anchor directly on <a href="tel:..."> (handles tel://050... and off-screen rows!)
    const telLinks = Array.from(document.querySelectorAll('a[href^="tel:"]'))
      .filter(a => !a.closest('#sb-qf-host'));

    for (const telLink of telLinks) {
      const phone = normalizeIlPhone(telLink.getAttribute('href').replace(/^tel:/i, ''));
      let row = telLink.parentElement;
      let bestRow = row;
      for (let d = 0; d < 6 && row && row !== document.body; d++) {
        const linkCount = row.querySelectorAll('a[href^="tel:"]').length;
        const rowTxt = (row.textContent || '').trim();
        if (linkCount > 1 || rowTxt.length >= 260) break;
        if (/[\u0590-\u05FF]/.test(rowTxt)) bestRow = row;
        if (roles.some(r => rowTxt.includes(r))) break;
        row = row.parentElement;
      }
      if (!bestRow) continue;

      const lines = (bestRow.innerText || bestRow.textContent || '')
        .split(/[\r\n]+/)
        .map(s => s.replace(/\s+/g, ' ').trim())
        .filter(t => t.length >= 2 && t.length <= 60 && !t.includes('ענ"א') && !t.includes('ק"מ') && !/^\+?\d[\d\s-]{6,}$/.test(t));

      const role = lines.find(t => roles.includes(t)) || lines.find(t => roles.some(r => t === r || t.includes(r))) || 'צוות';
      const name = lines.find(t => /[\u0590-\u05FF]/.test(t) && !roles.includes(t)) || role;
      addOrMergeMember(name, role, phone);
    }

    if (crew.length > 0) return crew;

    // 2. Fallback: walk role labels using isDisplayedInDom (works even below the fold)
    const roleNodes = Array.from(document.querySelectorAll('*'))
      .filter(el => isDisplayedInDom(el) && el.children.length === 0 && roles.includes(el.textContent.trim()));

    for (const rNode of roleNodes) {
      const role = rNode.textContent.trim();
      let row = rNode.parentElement;
      for (let i = 0; i < 4 && row; i++) {
        const rect = row.getBoundingClientRect();
        if (rect.height >= 42 && rect.height <= 160 && (row.querySelector('a[href^="tel:"], svg, button') || i >= 2)) {
          break;
        }
        row = row.parentElement;
      }
      if (!row) row = rNode.parentElement;
      if (!row) continue;

      let name = '';
      if (rNode.previousElementSibling && isDisplayedInDom(rNode.previousElementSibling)) {
        name = rNode.previousElementSibling.textContent.trim();
      }
      if (!name) {
        const texts = Array.from(row.querySelectorAll('*'))
          .filter(c => c !== rNode && c.children.length === 0 && isDisplayedInDom(c))
          .map(c => c.textContent.trim())
          .filter(t => t.length >= 2 && t.length <= 40 && /[\u0590-\u05FF]/.test(t) && !roles.includes(t) && !t.includes('ענ"א') && !t.includes('ק"מ'));
        if (texts.length > 0) name = texts[0];
      }
      if (!name) name = role;

      let phone = '';
      const telLink = row.querySelector('a[href^="tel:"]');
      if (telLink) phone = normalizeIlPhone(telLink.getAttribute('href').replace(/^tel:/i, ''));
      if (!phone) phone = scanFiberForPhone(row);
      if (!phone && window.__SB_QF_PHONE_CACHE__) {
        phone = window.__SB_QF_PHONE_CACHE__[name.replace(/\s+/g, ' ').trim()] || '';
      }
      addOrMergeMember(name, role, phone);
    }
    return crew;
  }

  // ---------------------------------------------------------------------------
  // 5E. Live Trip Tracking (Android Foreground Service + Browser GPS Fallback)
  // ---------------------------------------------------------------------------
  let browserGeoWatchId = null;
  let browserIdleTimer = null;

  const TRIP_MAX_ACCURACY_METERS = 20;
  const TRIP_MIN_STATIONARY_METERS = 12;
  const TRIP_LOW_SPEED_THRESHOLD_MPS = 0.5;
  const TRIP_LOW_SPEED_STANDSTILL_FIXES = 3;
  const TRIP_MAX_SEGMENT_METERS = 1500;
  const TRIP_MAX_SPEED_MPS = 55;
  const TRIP_REANCHOR_REJECTED_FIXES = 3;

  function haversineMeters(lat1, lon1, lat2, lon2) {
    const R = 6371000;
    const toRad = d => (d * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function processTripLocationFix(bt, fix) {
    if (!bt || !bt.active || !fix) return 0;
    const lat = Number(fix.latitude);
    const lng = Number(fix.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return 0;

    bt.fixesReceived = Number(bt.fixesReceived || 0) + 1;

    const hasAccuracy = typeof fix.accuracy === 'number' && Number.isFinite(fix.accuracy) && fix.accuracy >= 0;
    const accuracy = hasAccuracy ? fix.accuracy : 0;
    if (hasAccuracy && accuracy > TRIP_MAX_ACCURACY_METERS) {
      bt.fixesRejectedAccuracy = Number(bt.fixesRejectedAccuracy || 0) + 1;
      return 0;
    }

    const hasSpeed = typeof fix.speed === 'number' && Number.isFinite(fix.speed) && fix.speed >= 0;
    const fixTimeMs = (typeof fix.timestamp === 'number' && Number.isFinite(fix.timestamp) && fix.timestamp > 0)
      ? fix.timestamp
      : Date.now();

    if (bt.lastLat == null || bt.lastLng == null) {
      if (hasSpeed) {
        bt.lowSpeedStreak = fix.speed < TRIP_LOW_SPEED_THRESHOLD_MPS ? Number(bt.lowSpeedStreak || 0) + 1 : 0;
      }
      bt.lastLat = lat;
      bt.lastLng = lng;
      bt.lastFixTimeMs = fixTimeMs;
      bt.consecutiveRejectedDist = 0;
      return 0;
    }

    const dist = haversineMeters(bt.lastLat, bt.lastLng, lat, lng);
    const hasPrevTime = typeof bt.lastFixTimeMs === 'number' && Number.isFinite(bt.lastFixTimeMs) && bt.lastFixTimeMs > 0;
    const rawDtSec = hasPrevTime ? (fixTimeMs - bt.lastFixTimeMs) / 1000 : null;
    const dtSec = hasPrevTime ? Math.max(1, rawDtSec) : null;

    // Missing speed (null/NaN/negative) is treated as unknown; fall back to computed dist/time speed and never reset streak on unknown
    const effectiveSpeed = hasSpeed
      ? fix.speed
      : (rawDtSec !== null && rawDtSec > 0 ? dist / rawDtSec : null);

    if (effectiveSpeed !== null) {
      if (effectiveSpeed < TRIP_LOW_SPEED_THRESHOLD_MPS) {
        bt.lowSpeedStreak = Number(bt.lowSpeedStreak || 0) + 1;
      } else {
        bt.lowSpeedStreak = 0;
      }
    }

    if (bt.lowSpeedStreak >= TRIP_LOW_SPEED_STANDSTILL_FIXES) {
      bt.fixesRejectedStationary = Number(bt.fixesRejectedStationary || 0) + 1;
      return 0;
    }

    if (dist > TRIP_MAX_SEGMENT_METERS || (dtSec !== null && (dist / dtSec) > TRIP_MAX_SPEED_MPS)) {
      bt.consecutiveRejectedDist = Number(bt.consecutiveRejectedDist || 0) + 1;
      const plausibleGapOverLimit = dist > TRIP_MAX_SEGMENT_METERS && dtSec !== null && (dist / dtSec) <= TRIP_MAX_SPEED_MPS;
      if (plausibleGapOverLimit || bt.consecutiveRejectedDist >= TRIP_REANCHOR_REJECTED_FIXES) {
        bt.lastLat = lat;
        bt.lastLng = lng;
        bt.lastFixTimeMs = fixTimeMs;
        bt.consecutiveRejectedDist = 0;
      }
      return 0;
    }
    bt.consecutiveRejectedDist = 0;

    const stationaryFloor = Math.max(TRIP_MIN_STATIONARY_METERS, accuracy);
    if (dist < stationaryFloor) {
      bt.fixesRejectedStationary = Number(bt.fixesRejectedStationary || 0) + 1;
      return 0;
    }

    bt.totalMeters = Number(bt.totalMeters || 0) + dist;
    bt.metersAdded = Number(bt.metersAdded || 0) + dist;
    bt.lastLat = lat;
    bt.lastLng = lng;
    bt.lastFixTimeMs = fixTimeMs;
    if (dist >= 50 || (effectiveSpeed !== null && effectiveSpeed >= 2.5)) {
      bt.lastMoveMs = Date.now();
      bt.idleAlertShown = false;
    }
    return dist;
  }

  function loadBrowserTrip() {
    try {
      const raw = storageGet(BROWSER_TRIP_KEY);
      const p = typeof raw === 'string' ? JSON.parse(raw) : raw;
      return p && typeof p === 'object' ? p : { active: false };
    } catch (_) {
      return { active: false };
    }
  }

  function saveBrowserTrip(t) {
    try { storageSet(BROWSER_TRIP_KEY, JSON.stringify(t || { active: false })); } catch (_) {}
  }

  function playChime() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, ctx.currentTime);
      osc.frequency.setValueAtTime(1174, ctx.currentTime + 0.12);
      gain.gain.setValueAtTime(0.14, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.45);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.46);
    } catch (_) {}
  }

  function getLiveTripState() {
    if (window.AndroidTrip && typeof window.AndroidTrip.getTripState === 'function') {
      try {
        const parsed = JSON.parse(window.AndroidTrip.getTripState());
        if (!parsed || !parsed.active) return { active: false };
        if (parsed && parsed.active && Number(parsed.startOdo || 0) > 0 && !(Number(parsed.estimatedOdo) > 0)) {
          parsed.estimatedOdo = Number(parsed.startOdo) + Math.ceil(Math.max(0, Number(parsed.gpsKm || 0)));
        }
        return parsed;
      } catch (_) {}
    }
    const bt = loadBrowserTrip();
    if (!bt.active) return { active: false };
    const now = Date.now();
    const km = (bt.totalMeters || 0) / 1000;
    const startOdo = Number(bt.startOdo || 0);
    return {
      active: true,
      startTimeMs: bt.startTimeMs || now,
      elapsedSec: Math.max(0, Math.floor((now - (bt.startTimeMs || now)) / 1000)),
      gpsKm: Math.round(km * 10) / 10,
      startOdo,
      estimatedOdo: startOdo > 0 ? startOdo + Math.ceil(Math.max(0, km)) : 0,
      idleMinutes: Math.max(0, Math.floor((now - (bt.lastMoveMs || now)) / 60000)),
      idleAlertShown: Boolean(bt.idleAlertShown),
      route: bt.route || '',
      plate: bt.plate || '',
      ticketUrl: bt.ticketUrl || '',
      ticketId: bt.ticketId || '',
      fixesReceived: Number(bt.fixesReceived || 0),
      fixesRejectedAccuracy: Number(bt.fixesRejectedAccuracy || 0),
      fixesRejectedStationary: Number(bt.fixesRejectedStationary || 0),
      metersAdded: Math.round(Number(bt.metersAdded || 0) * 10) / 10
    };
  }

  function startBrowserTripWatcher() {
    if (browserGeoWatchId === null && navigator.geolocation) {
      try {
        browserGeoWatchId = navigator.geolocation.watchPosition(pos => {
          const bt = loadBrowserTrip();
          if (!bt.active) return;
          const c = pos && pos.coords ? pos.coords : null;
          if (!c) return;
          processTripLocationFix(bt, {
            latitude: c.latitude,
            longitude: c.longitude,
            accuracy: c.accuracy,
            speed: c.speed,
            timestamp: pos.timestamp || Date.now()
          });
          saveBrowserTrip(bt);
        }, () => {}, { enableHighAccuracy: true, maximumAge: 5000, timeout: 10000 });
      } catch (_) {}
    }
    if (!browserIdleTimer) {
      browserIdleTimer = setInterval(() => {
        const bt = loadBrowserTrip();
        if (!bt.active) return;
        const now = Date.now();
        if (now - (bt.lastMoveMs || now) >= 30 * 60 * 1000 && now >= (bt.snoozeUntilMs || 0) && !bt.idleAlertShown) {
          bt.idleAlertShown = true;
          saveBrowserTrip(bt);
          playChime();
          showToast('⏸️ עברו 30 דקות עצירה — מומלץ לסגור כרטיס!');
        }
      }, 15000);
    }
  }

  function startLiveTripTracking(meta) {
    const payload = {
      route: meta.route || '',
      plate: meta.plate || '',
      startOdo: Number(meta.startOdo || 0),
      ticketUrl: meta.ticketUrl || location.href,
      ticketId: meta.ticketId || ''
    };
    if (window.AndroidTrip && typeof window.AndroidTrip.startTrip === 'function') {
      window.AndroidTrip.startTrip(JSON.stringify(payload));
    } else {
      const now = Date.now();
      saveBrowserTrip({
        active: true,
        startTimeMs: now,
        lastMoveMs: now,
        totalMeters: 0,
        startOdo: payload.startOdo,
        route: payload.route,
        plate: payload.plate,
        ticketUrl: payload.ticketUrl,
        ticketId: payload.ticketId,
        lastLat: null,
        lastLng: null,
        lastFixTimeMs: null,
        lowSpeedStreak: 0,
        fixesReceived: 0,
        fixesRejectedAccuracy: 0,
        fixesRejectedStationary: 0,
        metersAdded: 0,
        idleAlertShown: false,
        snoozeUntilMs: 0
      });
      startBrowserTripWatcher();
    }
    renderTicketHud();
  }

  function stopLiveTripTracking() {
    if (window.AndroidTrip && typeof window.AndroidTrip.stopTrip === 'function') {
      window.AndroidTrip.stopTrip();
    }
    saveBrowserTrip({ active: false });
    if (browserGeoWatchId !== null && navigator.geolocation) {
      try { navigator.geolocation.clearWatch(browserGeoWatchId); } catch (_) {}
      browserGeoWatchId = null;
    }
    if (browserIdleTimer) {
      clearInterval(browserIdleTimer);
      browserIdleTimer = null;
    }
    renderTicketHud();
  }

  window.__SB_QF_SIM_ADD_KM__ = function (km) {
    const bt = loadBrowserTrip();
    if (!bt.active) {
      showToast('הפעל נסיעה ("כן הגעתי") לפני הוספת ק"מ');
      return;
    }
    bt.totalMeters = (bt.totalMeters || 0) + Number(km || 0) * 1000;
    bt.lastMoveMs = Date.now();
    bt.idleAlertShown = false;
    saveBrowserTrip(bt);
    renderTicketHud();
    showToast(`🛣️ נוספו +${km} ק"מ מדומים`);
  };

  window.__SB_QF_SIM_IDLE__ = function () {
    const bt = loadBrowserTrip();
    if (!bt.active) {
      showToast('הפעל נסיעה ("כן הגעתי") לפני בדיקת עצירה');
      return;
    }
    bt.idleAlertShown = true;
    saveBrowserTrip(bt);
    playChime();
    showToast('⏸️ עברו 30 דקות עצירה — לסגור כרטיס?');
    openQuickCloseModal();
  };

  function formatDurationMMSS(sec) {
    const s = Math.max(0, Number(sec || 0));
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const secs = s % 60;
    const pad = n => String(n).padStart(2, '0');
    return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
  }

  let quickCloseInProgress = false;

  function findEndTripDialog() {
    const candidates = Array.from(document.querySelectorAll('[role="dialog"], .MuiDialog-paper, .MuiDialog-root, .MuiModal-root, #close-ticket-modal'))
      .filter(el => !el.closest('#sb-qf-host') && isVisible(el));
    // Prefer innermost dialog container (e.g. [role="dialog"] / .MuiDialog-paper over outer .MuiDialog-root)
    const leafDialogs = candidates.filter(d => !candidates.some(other => other !== d && d.contains(other)));
    const pool = leafDialogs.length > 0 ? leafDialogs : candidates;
    for (let i = 0; i < pool.length; i++) {
      const dlg = pool[i];
      const txt = String(dlg.innerText || dlg.textContent || '');
      if (
        /הנסיעה\s*הסתיימה/.test(txt) ||
        /סיום\s*נסיעה/.test(txt) ||
        /ק["״׳']?מ\s*(סיום|סופי)/.test(txt) ||
        /קילומטראז['״׳]?\s*(סופי|סיום)/.test(txt)
      ) {
        return dlg;
      }
    }
    return null;
  }

  function matchEndKmLabelQualifier(txt) {
    const clean = String(txt || '').replace(/\s+/g, ' ').trim();
    if (!clean) return '';
    if (/התחל|תחילת|פתיחה/.test(clean)) return '';
    const hasKmTerm = /(?:ק["״׳']?מ|קילומטראז['״׳']?|מד\s*(?:אוץ|מרחק|ק["״׳']?מ))/.test(clean);
    if (!hasKmTerm) return '';
    const m = clean.match(/(?:^|[\s\-–—:])(ב?סיום\s+נסיעה|ב?סיום|סופי)(?:$|[\s\-–—:*?!.,])/);
    if (!m) return '';
    const q = m[1];
    if (/נסיעה/.test(q)) return 'end_trip';
    if (q === 'סופי') return 'final';
    return 'end';
  }

  function isEndKmLabelText(txt) {
    return Boolean(matchEndKmLabelQualifier(txt));
  }

  function isTimeOrDateLabelText(txt) {
    const clean = String(txt || '').replace(/\s+/g, ' ').trim();
    if (!clean || isEndKmLabelText(clean)) return false;
    return /שעת|שעה|זמן|תאריך|\btime\b|\bhour\b|\bdate\b/i.test(clean);
  }

  function collectInputLabelTexts(inp, dlg) {
    const texts = [];
    const pushText = t => {
      const s = String(t || '').replace(/\s+/g, ' ').trim();
      if (s && !texts.includes(s)) texts.push(s);
    };

    if (inp.labels && inp.labels.length) {
      Array.from(inp.labels).forEach(l => pushText(l.textContent));
    }
    if (inp.id && dlg) {
      Array.from(dlg.querySelectorAll('label[for]')).forEach(l => {
        if (l.getAttribute('for') === inp.id) pushText(l.textContent);
      });
    }
    const labelledBy = inp.getAttribute('aria-labelledby');
    if (labelledBy) {
      labelledBy.split(/\s+/).forEach(refId => {
        const refEl = document.getElementById(refId);
        if (refEl) pushText(refEl.textContent);
      });
    }
    pushText(inp.getAttribute('aria-label'));
    pushText(inp.getAttribute('placeholder'));

    const isNonHiddenInput = el => el.tagName === 'INPUT' && (el.type || '').toLowerCase() !== 'hidden';
    const formCtrl = inp.closest('.MuiFormControl-root, .MuiTextField-root');
    if (formCtrl && (!dlg || dlg.contains(formCtrl))) {
      const fcInputs = Array.from(formCtrl.querySelectorAll('input')).filter(isNonHiddenInput);
      if (fcInputs.length <= 1) {
        Array.from(formCtrl.querySelectorAll('label, legend, .MuiInputLabel-root, .MuiFormLabel-root'))
          .forEach(l => pushText(l.textContent));
      }
    }

    let cur = inp.parentElement;
    for (let d = 0; cur && d < 3 && cur !== dlg && cur !== document.body; d++, cur = cur.parentElement) {
      const subInputs = Array.from(cur.querySelectorAll('input')).filter(isNonHiddenInput);
      if (subInputs.length > 1) break;
      const lblNodes = Array.from(cur.querySelectorAll('label, legend, p, span, h4, h5, h6, div'))
        .filter(n => n !== inp && !n.contains(inp) && n.children.length === 0 && !n.closest('button, .MuiFormHelperText-root, [role="alert"], [id*="error" i]'));
      lblNodes.forEach(n => pushText(n.textContent));
    }

    return texts;
  }

  function findEndKmInputInDialog(dlg) {
    if (!dlg) return null;
    const rejectedTypes = new Set(['hidden', 'checkbox', 'radio', 'time', 'date', 'datetime-local', 'button', 'submit', 'reset']);
    const inputs = Array.from(dlg.querySelectorAll('input'))
      .filter(inp => !inp.closest('#sb-qf-host') && isVisible(inp));

    for (let i = 0; i < inputs.length; i++) {
      const inp = inputs[i];
      const typ = String(inp.type || 'text').toLowerCase();
      if (rejectedTypes.has(typ) || inp.disabled || inp.readOnly) continue;

      const curVal = String(inp.value || '').trim();
      if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(curVal) || /^\d{1,2}[./-]\d{1,2}[./-]\d{2,4}$/.test(curVal)) continue;
      if (/\d{1,2}:\d{2}/.test(curVal) && /\d{1,2}[./-]\d{1,2}[./-]\d{2,4}/.test(curVal)) continue; // combined date+time picker value

      const labels = collectInputLabelTexts(inp, dlg);
      if (labels.some(isTimeOrDateLabelText) && !labels.some(isEndKmLabelText)) continue;
      if (labels.some(isEndKmLabelText)) return inp;
    }
    return null;
  }

  function findExactFinishTripButton(dlg) {
    if (!dlg) return null;
    const btns = Array.from(dlg.querySelectorAll('button, [role="button"]'))
      .filter(b => !b.closest('#sb-qf-host') && isVisible(b));
    return btns.find(b => /^סיום\s+נסיעה$/.test(String(b.textContent || '').replace(/\s+/g, ' ').trim())) || null;
  }

  // Entry point B: the ticket page itself has a 'סיום נסיעה' button (outside any dialog) that opens the end-km dialog.
  function findPageFinishTripButton(targetInfo, opts) {
    if (findEndTripDialog()) return null;
    const includeDisabled = Boolean(opts && opts.includeDisabled);
    const btns = Array.from(document.querySelectorAll('button, [role="button"]'))
      .filter(b => !b.closest('#sb-qf-host') && !b.closest('[role="dialog"], .MuiDialog-root, .MuiModal-root') && (includeDisabled || !isButtonDisabled(b)) && isVisible(b));
    const btn = btns.find(b => /^סיום\s+נסיעה$/.test(String(b.textContent || '').replace(/\s+/g, ' ').trim())) || null;
    if (!btn || !targetInfo) return btn;
    try {
      const want = String(targetInfo.ticketId || '').replace(/\D/g, '');
      const have = String(extractOpenTicketMeta().ticketId || '').replace(/\D/g, '');
      if (want && have && want !== have) return null;
      if (targetInfo.strict && want && !have) return null;
    } catch (_) {}
    return btn;
  }

  function extractDialogValidationError(dlg) {
    if (!dlg) return '';
    const errNodes = Array.from(dlg.querySelectorAll(
      '.MuiFormHelperText-root.Mui-error, .MuiAlert-message, [role="alert"], [id*="error" i], [class*="error" i], .Mui-error'
    )).filter(el => {
      if (!el || el.closest('#sb-qf-host') || !isVisible(el)) return false;
      if (el.matches('label, input, button, .MuiInputBase-root, .MuiOutlinedInput-root, .MuiFormControl-root')) return false;
      if (el.querySelector('input, button')) return false;
      const t = String(el.textContent || '').replace(/\s+/g, ' ').trim();
      return t.length >= 2 && t.length <= 200;
    });

    const leafErrors = errNodes.filter(el => !errNodes.some(other => other !== el && el.contains(other)));
    const pool = leafErrors.length > 0 ? leafErrors : errNodes;
    if (pool.length > 0) {
      return String(pool[0].textContent || '').replace(/\s+/g, ' ').trim();
    }

    const redText = Array.from(dlg.querySelectorAll('p, span, div'))
      .filter(el => {
        if (!el || el.closest('#sb-qf-host') || el.children.length > 0 || !isVisible(el)) return false;
        if (el.closest('button, label, h1, h2, h3')) return false;
        const t = String(el.textContent || '').replace(/\s+/g, ' ').trim();
        if (t.length < 3 || t.length > 200) return false;
        const c = window.getComputedStyle(el).color || '';
        const m = c.match(/rgb\((\d+),\s*(\d+),\s*(\d+)\)/);
        return Boolean(m && Number(m[1]) >= 170 && Number(m[2]) <= 95 && Number(m[3]) <= 95);
      });
    return redText.length > 0 ? String(redText[0].textContent || '').replace(/\s+/g, ' ').trim() : '';
  }

  function getCurrentSmartBaseView() {
    const hash = String(location.hash || '');
    if (/#\/(?:task|ticket|mission|workcard)\//i.test(hash)) {
      return 'ticket';
    }
    if (hash.includes('/home/requests')) {
      return 'list';
    }
    if (extractOpenTicketMeta().isTicketPage) {
      return 'ticket';
    }
    if (detectRequestsListTicketState().onList) {
      return 'list';
    }
    return 'other';
  }

  function findMatchingTicketCardOnList(targetInfo) {
    const rawCards = Array.from(document.querySelectorAll('[data-sim-ticket-card], .MuiCard-root, .MuiPaper-root, article, li, [role="button"]'))
      .filter(el => {
        if (!el || el.closest('#sb-qf-host') || !isVisible(el)) return false;
        const t = el.textContent || '';
        if (!/נסיעה|מסלול/.test(t) || t.length > 1500) return false;
        if (((t.match(/נסיעה\s+\d{3,12}/g) || []).length) > 1) return false;
        const r = el.getBoundingClientRect();
        return r.height >= 50 && r.height <= 560 && r.width >= 160;
      });

    // Deduplicate nested containers (keep outermost single-ticket card if nested, or innermost non-wrapper)
    const cards = rawCards.filter(c => !rawCards.some(other => other !== c && other.contains(c) && other.getBoundingClientRect().height <= 560));
    if (cards.length === 0) return null;

    const hasTargetCriteria = Boolean(
      targetInfo &&
      (targetInfo.ticketId || extractTicketIdFromUrl(targetInfo.ticketUrl) || extractRouteTokens(targetInfo.route).length > 0 || targetInfo.plate)
    );

    if (hasTargetCriteria) {
      const scored = cards.map(card => ({ card, ...scoreCardMatch(card, targetInfo) }));
      const matches = scored.filter(s => s.matched && !s.wrongId).sort((a, b) => b.score - a.score);
      if (matches.length === 1) return matches[0].card;
      if (matches.length > 1 && matches[0].score > matches[1].score) return matches[0].card;
      if (targetInfo && targetInfo.strict) return null;
    }

    const activeCards = cards.filter(c => {
      const isActive = (c.textContent || '').includes('בנסיעה') || collectYesArrivedCandidates(c, { includeDisabled: true }).length > 0;
      return isActive && !scoreCardMatch(c, targetInfo).wrongId;
    });
    return activeCards.length === 1 ? activeCards[0] : null;
  }

  async function navigateToOtherQuickCloseView(fromView, targetInfo) {
    const detailHash = (targetInfo && targetInfo.ticketUrl && /#\/(?:task|ticket|mission|workcard)\//i.test(targetInfo.ticketUrl))
      ? targetInfo.ticketUrl.slice(targetInfo.ticketUrl.indexOf('#/'))
      : (targetInfo && targetInfo.ticketId ? `#/task/${targetInfo.ticketId}` : '');

    if (fromView === 'ticket') {
      if (location.hash !== '#/home/requests') {
        location.hash = '#/home/requests';
      }
      await delay(400);
      if (getCurrentSmartBaseView() === 'ticket') {
        const backBtn = Array.from(document.querySelectorAll('#btn-ticket-back, button[aria-label*="חזור"], button[aria-label*="back" i], header button'))
          .find(b => !b.closest('#sb-qf-host') && isVisible(b));
        if (backBtn) {
          safeReactClick(backBtn);
          await delay(400);
        }
      }
      return true;
    }

    if (fromView === 'list') {
      const card = findMatchingTicketCardOnList(targetInfo);
      if (card) {
        safeReactClick(card);
        const switched = await waitForCondition(() => getCurrentSmartBaseView() === 'ticket', 1500, 120);
        if (switched) return true;
      }
      if (detailHash && location.hash !== detailHash) {
        location.hash = detailHash;
        await delay(400);
        return true;
      }
      return Boolean(card);
    }

    const fallbackHash = detailHash || '#/home/requests';
    if (location.hash !== fallbackHash) {
      location.hash = fallbackHash;
      await delay(400);
      return true;
    }
    return false;
  }

  function getTicketClosureEvidence(targetInfo, hashBeforeConfirm) {
    if (findEndTripDialog()) return '';

    const meta = extractOpenTicketMeta();
    if (meta.isTicketPage) {
      // Never claim success if any arrival button (even disabled) is still visible
      const stillHasYes = collectYesArrivedCandidates(document, { includeDisabled: true }).length > 0;
      if (stillHasYes) return '';
      if (findPageFinishTripButton(null, { includeDisabled: true })) return '';
      if (meta.isFinished) return 'ticket_finished';
      return !meta.isPending ? 'ticket_not_pending' : '';
    }

    const listState = detectRequestsListTicketState();
    if (listState.onList) {
      const hasTargetCriteria = Boolean(
        targetInfo &&
        (targetInfo.ticketId || extractTicketIdFromUrl(targetInfo.ticketUrl) || extractRouteTokens(targetInfo.route).length > 0 || targetInfo.plate)
      );
      if (findYesArrivedCandidate(targetInfo, { includeDisabled: true }).btn) return '';
      if (!hasTargetCriteria && collectYesArrivedCandidates(document, { includeDisabled: true }).length > 0) return '';
      const card = findMatchingTicketCardOnList(targetInfo);
      if (!card) return (!listState.hasPending || hasTargetCriteria) ? 'list_card_gone' : '';
      if (collectYesArrivedCandidates(card, { includeDisabled: true }).length > 0) return '';
      const cardTxt = String(card.innerText || card.textContent || '');
      if (/בהמתנה|מחכה לחתימה|ממתינה לאישור/.test(cardTxt)) return '';
      if (/הסתיימה|הושלמה|נסגרה|סגור|סגורה|ק["״׳']?מ\s*(סופי|ב?סיום)/.test(cardTxt)) return 'list_card_closed_text';
      return !cardTxt.includes('בנסיעה') ? 'list_card_not_in_trip' : '';
    }

    return (
      hashBeforeConfirm &&
      location.hash !== hashBeforeConfirm &&
      collectYesArrivedCandidates(document, { includeDisabled: true }).length === 0
    ) ? 'hash_changed' : '';
  }

  function isTicketVerifiedClosed(targetInfo, hashBeforeConfirm) {
    return Boolean(getTicketClosureEvidence(targetInfo, hashBeforeConfirm));
  }

  async function executeQuickCloseOnPage(endOdo, targetUrl, opts) {
    const qcLog = (code, fields) => {
      try {
        if (typeof logQuickClose === 'function') logQuickClose(code, fields);
      } catch (_) {}
    };

    if (quickCloseInProgress) {
      qcLog('stop', { reason: 'in_progress' });
      showToast('⏳ סגירה מהירה כבר בתהליך...');
      return false;
    }
    quickCloseInProgress = true;

    try {
      const cfg = opts && typeof opts === 'object' ? opts : {};
      const searchTimeoutMs = Number(cfg.searchTimeoutMs || 10000);
      const dialogTimeoutMs = Number(cfg.dialogTimeoutMs || 6000);
      const closeVerifyTimeoutMs = Number(cfg.closeVerifyTimeoutMs || 8000);

      const trip = getLiveTripState();
      const meta = extractOpenTicketMeta();
      const startOdo = Number(trip.startOdo || meta.startOdo || 0);
      const gpsKm = Number(trip.gpsKm || 0);
      const fallbackEnd = Number(trip.estimatedOdo) > 0 ? String(Math.round(Number(trip.estimatedOdo))) : (startOdo > 0 ? String(startOdo + Math.ceil(Math.max(0, gpsKm))) : '');
      const cleanEnd = String(endOdo || fallbackEnd || '').replace(/\D/g, '').slice(0, 6);
      if (!cleanEnd) {
        qcLog('stop', { reason: 'no_km' });
        showToast('יש להזין ק"מ סופי');
        return false;
      }

      const effectiveUrl = targetUrl || trip.ticketUrl || '';
      const effectiveTicketId = String(
        trip.ticketId || extractTicketIdFromUrl(effectiveUrl) || (meta.isTicketPage ? meta.ticketId : '') || ''
      ).trim();
      const effectiveRoute = trip.route || (meta.isTicketPage ? meta.route : '') || '';
      const effectivePlate = trip.plate || (meta.isTicketPage ? meta.plate : '') || '';
      const targetInfo = {
        ticketId: effectiveTicketId,
        route: effectiveRoute,
        plate: effectivePlate,
        ticketUrl: effectiveUrl,
        strict: true
      };

      let curView = getCurrentSmartBaseView();
      const initMatchHint = effectiveTicketId
        ? 'ticketId'
        : (extractRouteTokens(effectiveRoute).length > 0 ? 'route' : (effectivePlate ? 'plate' : 'none'));
      qcLog('start', { match: initMatchHint, view: curView, km_len: cleanEnd.length });

      const onWrongTicketDetail = Boolean(curView === 'ticket' && effectiveTicketId && meta.ticketId && meta.ticketId !== effectiveTicketId);
      if ((curView === 'other' || onWrongTicketDetail) && effectiveUrl && effectiveUrl.includes('#/')) {
        const hashPart = effectiveUrl.slice(effectiveUrl.indexOf('#/'));
        if (location.hash !== hashPart) {
          location.hash = hashPart;
          await delay(450);
          curView = getCurrentSmartBaseView();
        }
      } else if (onWrongTicketDetail && effectiveTicketId) {
        location.hash = `#/task/${effectiveTicketId}`;
        await delay(450);
        curView = getCurrentSmartBaseView();
      }

      let foundCand = null;
      let endDialog = null;
      // Entry point B first when we are inside the ticket: press its own 'סיום נסיעה' button (retry), end-km dialog opens.
      if (curView === 'ticket' && !findYesArrivedCandidate(targetInfo).btn) {
        for (let att = 1; att <= 3 && !endDialog; att++) {
          const fb = await waitForCondition(() => findPageFinishTripButton(targetInfo), att === 1 ? 2500 : 1000, 150);
          if (!fb) break;
          try { fb.scrollIntoView({ behavior: 'instant', block: 'center' }); } catch (_) {}
          await delay(120);
          qcLog('click_page_finish', { attempt: att });
          if (att === 1) safeReactClick(fb); else robustClick(fb);
          endDialog = await waitForCondition(findEndTripDialog, dialogTimeoutMs, 140);
        }
      }

      let yesBtn = endDialog ? null : await waitForCondition(() => {
        const c = findYesArrivedCandidate(targetInfo);
        if (c && c.btn) { foundCand = c; return c.btn; }
        return null;
      }, searchTimeoutMs, 150);

      if (!yesBtn && !endDialog) {
        const navigated = await navigateToOtherQuickCloseView(curView, targetInfo);
        qcLog('switch_view', { from: curView, to: getCurrentSmartBaseView(), ok: navigated ? 'yes' : 'no' });
        if (navigated) {
          yesBtn = await waitForCondition(() => {
            const c = findYesArrivedCandidate(targetInfo);
            if (c && c.btn) { foundCand = c; return c.btn; }
            return null;
          }, searchTimeoutMs, 150);
        }
      }

      if (!yesBtn && !endDialog) {
        const diag = findYesArrivedCandidate(targetInfo);
        const stopReason = diag.reason === 'ambiguous'
          ? '2+_candidates'
          : (diag.reason === 'wrong_ticket' ? 'wrong_ticket' : 'no_card');
        qcLog('arrival_btn', { found: 'no', match: 'none', candidates: diag.candidatesCount });
        qcLog('stop', { reason: stopReason });
        if (diag.reason === 'ambiguous') {
          showToast('נמצאו כמה כרטיסים פעילים עם "כן, הגעתי" ולא ניתן לזהות את הכרטיס הפעיל — פתח את הכרטיס הנכון ונסה שוב');
        } else if (diag.reason === 'wrong_ticket') {
          showToast('כפתור "כן, הגעתי" במסך שייך לכרטיס אחר — פתח את הכרטיס הפעיל ונסה שוב');
        } else {
          showToast('לא נמצא כפתור "כן, הגעתי" במסך הכרטיס או ברשימת הכרטיסים');
        }
        return false;
      }

      if (!endDialog) qcLog('arrival_btn', {
        found: 'yes',
        match: (foundCand && foundCand.matchMethod) || 'none',
        candidates: (foundCand && foundCand.candidatesCount) || 1
      });

      if (!endDialog) { try { yesBtn.scrollIntoView({ behavior: 'instant', block: 'center' }); } catch (_) {} }
      await delay(150);

      const usedFiberClick = endDialog ? false : Boolean(getReactOnClick(yesBtn));
      const dlgStart1 = Date.now();
      if (!endDialog) {
        qcLog('click_arrival', { method: usedFiberClick ? 'fiber' : 'robustClick' });
        safeReactClick(yesBtn);
        endDialog = await waitForCondition(findEndTripDialog, dialogTimeoutMs, 140);
      }
      if (endDialog && !yesBtn) {
        qcLog('dialog', { appeared: 'yes', ms: 0, via: 'page_finish' });
      } else if (endDialog) {
        qcLog('dialog', { appeared: 'yes', ms: Date.now() - dlgStart1 });
      } else if (yesBtn && usedFiberClick && yesBtn.isConnected && !isButtonDisabled(yesBtn)) {
        qcLog('dialog', { appeared: 'no', ms: Date.now() - dlgStart1, retry: 'robustClick' });
        qcLog('click_arrival', { method: 'robustClick', retry: '1' });
        const dlgStart2 = Date.now();
        robustClick(yesBtn);
        endDialog = await waitForCondition(findEndTripDialog, dialogTimeoutMs, 140);
        qcLog('dialog', { appeared: endDialog ? 'yes' : 'no', ms: Date.now() - dlgStart2 });
      } else {
        qcLog('dialog', { appeared: 'no', ms: Date.now() - dlgStart1 });
      }

      if (!endDialog) {
        qcLog('stop', { reason: 'timeout' });
        showToast('כפתור "כן, הגעתי" נמצא ונלחץ, אך חלון "הנסיעה הסתיימה?" לא נפתח');
        return false;
      }

      const endInput = await waitForCondition(() => {
        const dlgNow = findEndTripDialog() || endDialog;
        return findEndKmInputInDialog(dlgNow);
      }, 1500, 120);

      if (!endInput) {
        qcLog('end_km_field', { found: 'no', qualifier: 'none', km_len: cleanEnd.length });
        qcLog('stop', { reason: 'no_end_km_field' });
        showToast('חלון "הנסיעה הסתיימה?" נפתח, אך שדה "ק"מ סיום" לא נמצא');
        return false;
      }

      const dlgForQual = findEndTripDialog() || endDialog;
      const matchedQual = collectInputLabelTexts(endInput, dlgForQual)
        .map(t => matchEndKmLabelQualifier(t))
        .find(Boolean) || 'none';
      qcLog('end_km_field', { found: 'yes', qualifier: matchedQual, km_len: cleanEnd.length });

      setNativeInputValue(endInput, cleanEnd);
      await delay(120);
      if (String(endInput.value || '').replace(/\D/g, '') !== cleanEnd) {
        setNativeInputValue(endInput, cleanEnd);
        const rpIn = getReactProps(endInput);
        if (rpIn && typeof rpIn.onChange === 'function') {
          try { rpIn.onChange({ target: endInput, currentTarget: endInput }); } catch (_) {}
        }
      }
      try {
        endInput.dispatchEvent(typeof FocusEvent === 'function' ? new FocusEvent('blur', { bubbles: false }) : new Event('blur'));
      } catch (_) {}
      try {
        endInput.dispatchEvent(typeof FocusEvent === 'function' ? new FocusEvent('focusout', { bubbles: true }) : new Event('focusout', { bubbles: true }));
      } catch (_) {}
      await delay(150);

      const dlgNow = findEndTripDialog() || endDialog;
      let confirmCloseBtn = findExactFinishTripButton(dlgNow);
      if (!confirmCloseBtn) {
        qcLog('stop', { reason: 'no_submit_btn' });
        showToast('לא נמצא כפתור "סיום נסיעה" בחלון הסגירה');
        return false;
      }

      if (isButtonDisabled(confirmCloseBtn)) {
        const becameEnabled = await waitForCondition(() => {
          const btnNow = findExactFinishTripButton(findEndTripDialog() || dlgNow);
          return btnNow && !isButtonDisabled(btnNow) ? btnNow : null;
        }, 1200, 120);

        if (!becameEnabled) {
          const valErr = extractDialogValidationError(findEndTripDialog() || dlgNow);
          if (valErr) {
            qcLog('stop', { reason: 'validation', msg: typeof maskDigitsForLog === 'function' ? maskDigitsForLog(valErr) : '' });
            showToast(`לא ניתן לסיים נסיעה: ${maskIdRunsInText(valErr)}`);
          } else {
            qcLog('stop', { reason: 'submit_disabled' });
            showToast('כפתור "סיום נסיעה" נותר מושבת — בדוק את ק"מ הסיום בחלון');
          }
          return false;
        }
        confirmCloseBtn = becameEnabled;
      }

      const hashBeforeConfirm = location.hash;
      const usedConfirmFiberClick = Boolean(getReactOnClick(confirmCloseBtn));
      qcLog('submit_click', { method: usedConfirmFiberClick ? 'fiber' : 'robustClick' });
      safeReactClick(confirmCloseBtn);

      const waitForClosure = async (timeoutMs) => {
        const start = Date.now();
        while (Date.now() - start < timeoutMs) {
          const evidence = getTicketClosureEvidence(targetInfo, hashBeforeConfirm);
          if (evidence) {
            return { ok: true, evidence };
          }
          const openDlg = findEndTripDialog();
          if (openDlg && Date.now() - start >= 450) {
            const errText = extractDialogValidationError(openDlg);
            if (errText) {
              return { ok: false, error: errText };
            }
          }
          await delay(150);
        }
        return null;
      };

      let closureResult = await waitForClosure(closeVerifyTimeoutMs);
      if (!closureResult && usedConfirmFiberClick && confirmCloseBtn.isConnected && !isButtonDisabled(confirmCloseBtn) && findEndTripDialog()) {
        qcLog('submit_click', { method: 'robustClick', retry: '1' });
        robustClick(confirmCloseBtn);
        closureResult = await waitForClosure(closeVerifyTimeoutMs);
      }

      if (!closureResult || !closureResult.ok) {
        const openDlg = findEndTripDialog();
        const errText = (closureResult && closureResult.error) || (openDlg ? extractDialogValidationError(openDlg) : '');
        if (errText) {
          const maskedMsg = typeof maskDigitsForLog === 'function' ? maskDigitsForLog(errText) : '';
          qcLog('closed', { ok: 'no', reason: 'validation', msg: maskedMsg });
          qcLog('stop', { reason: 'validation', msg: maskedMsg });
          showToast(`לא ניתן לסיים נסיעה: ${maskIdRunsInText(errText)}`);
        } else if (openDlg) {
          const btnStill = findExactFinishTripButton(openDlg);
          if (btnStill && isButtonDisabled(btnStill)) {
            qcLog('closed', { ok: 'no', reason: 'submit_disabled' });
            qcLog('stop', { reason: 'submit_disabled' });
            showToast('כפתור "סיום נסיעה" נותר מושבת — הסגירה לא הושלמה');
          } else {
            qcLog('closed', { ok: 'no', reason: 'dialog_still_open' });
            qcLog('stop', { reason: 'timeout' });
            showToast('חלון הסגירה לא נסגר לאחר לחיצה על "סיום נסיעה" — בדוק ידנית');
          }
        } else {
          qcLog('closed', { ok: 'no', reason: 'not_verified_closed' });
          qcLog('stop', { reason: 'timeout' });
          showToast('חלון הסגירה נסגר, אך הכרטיס עדיין לא מופיע כסגור — בדוק ידנית');
        }
        return false;
      }

      qcLog('closed', { ok: 'yes', evidence: closureResult.evidence || 'verified' });
      const plate = effectivePlate || extractOpenTicketMeta().plate;
      if (plate) {
        if (!appData.lastOdometers) appData.lastOdometers = {};
        appData.lastOdometers[plate] = cleanEnd;
        saveData();
      }
      stopLiveTripTracking();
      setSignWatchState({ active: false });
      showToast(`✓ הכרטיס נסגר בהצלחה! (ק"מ סופי: ${cleanEnd})`);
      return true;
    } finally {
      quickCloseInProgress = false;
    }
  }

  function openQuickCloseModal(overrideOdo, overrideUrl) {
    if (quickCloseInProgress) {
      showToast('⏳ סגירה מהירה כבר בתהליך...');
      return;
    }
    const trip = getLiveTripState();
    const meta = extractOpenTicketMeta();
    const startOdo = Number(trip.startOdo || meta.startOdo || 0);
    const gpsKm = Number(trip.gpsKm || 0);
    const computedOdo = Number(trip.estimatedOdo) > 0 ? Number(trip.estimatedOdo) : (startOdo > 0 ? startOdo + Math.ceil(Math.max(0, gpsKm)) : 0);
    const estOdo = Number((computedOdo > 0 ? Math.max(computedOdo, Number(overrideOdo || 0)) : overrideOdo) || trip.estimatedOdo || 0);
    const ticketUrl = overrideUrl || trip.ticketUrl || location.href;

    closeModal.innerHTML = `
      <div class="qf-modal-card">
        <div class="row">
          <h3 class="lbl" style="margin:0;font-size:15px;">🏁 סגירה מהירה של כרטיס עבודה</h3>
          <button id="qf-close-cancel-x" type="button" class="icon-btn" style="width:32px;height:32px;">✕</button>
        </div>
        <div class="card accent" style="font-size:12px;gap:5px;">
          <div><strong>ק"מ התחלתי:</strong> ${startOdo || 'לא זוהה'}</div>
          <div><strong>מרחק GPS שנמדד:</strong> +${gpsKm.toFixed(1)} ק"מ</div>
          <div><strong>זמן נסיעה:</strong> ${formatDurationMMSS(trip.elapsedSec || 0)}</div>
        </div>
        <div>
          <label class="lbl" for="qf-close-odo">ק"מ סיום משוער (ניתן לתיקון לפי מד הרכב):</label>
          <input id="qf-close-odo" class="input odo-big" type="text" inputmode="numeric" value="${estOdo > 0 ? escapeHtml(String(estOdo)) : ''}" placeholder="הזן ק&quot;מ סיום" />
        </div>
        <button id="qf-close-confirm" type="button" class="run-btn">✓ סגור כרטיס עכשיו</button>
        <div class="grid-2">
          <button id="qf-close-stop-only" type="button" class="sm-btn" style="width:100%;">⏹️ הפסק מעקב בלבד</button>
          <button id="qf-close-dismiss" type="button" class="sm-btn" style="width:100%;">ביטול</button>
        </div>
      </div>
    `;
    closeModal.classList.add('open');

    const closePopup = () => closeModal.classList.remove('open');
    closeModal.querySelector('#qf-close-cancel-x').addEventListener('click', closePopup);
    closeModal.querySelector('#qf-close-dismiss').addEventListener('click', closePopup);
    closeModal.onclick = e => { if (e.target === closeModal) closePopup(); };

    closeModal.querySelector('#qf-close-stop-only').addEventListener('click', () => {
      stopLiveTripTracking();
      closePopup();
      showToast('מעקב הנסיעה הופסק');
    });

    const confirmBtn = closeModal.querySelector('#qf-close-confirm');
    let submitted = false;
    confirmBtn.addEventListener('click', async () => {
      if (submitted || quickCloseInProgress) return;
      const val = closeModal.querySelector('#qf-close-odo').value.replace(/\D/g, '');
      if (!val) { showToast('הזן ק"מ סיום'); return; }
      submitted = true;
      confirmBtn.disabled = true;
      closePopup();
      await executeQuickCloseOnPage(val, ticketUrl);
    });
  }

  window.__SMARTBASE_QUICK_CLOSE__ = function (estOdo, ticketUrl) {
    openQuickCloseModal(estOdo, ticketUrl);
  };

  // ---------------------------------------------------------------------------
  // 5F. Background Sign Watcher (Native Android Service + Browser 10s Fallback) & Live Trip HUD
  // ---------------------------------------------------------------------------
  let signWatchCountdown = 10;
  let allSignedNotifiedForUrl = '';
  let missionsBootstrapPromise = null;
  let lastMissionsBootstrapAt = 0;
  let signWatchArmInFlight = false;

  function pickNewestMissionFromCache(opts) {
    try {
      const list = Array.isArray(window.__SB_QF_LAST_MISSIONS__) ? window.__SB_QF_LAST_MISSIONS__ : [];
      if (list.length === 0) return null;
      const o = opts || {};
      const byNewest = (a, b) => (b.createdMs || 0) - (a.createdMs || 0) || (b.idNum || 0) - (a.idNum || 0);
      const wantId = String(o.ticketId || '').replace(/\D/g, '');
      if (wantId) {
        return list.find(m => m && m.id === wantId) || null;
      }
      const open = list.filter(m => m && !m.isClosed);
      if (open.length === 0) return null;
      let pool = open;
      if (o.pendingOnly) {
        pool = open.filter(m => !m.isAllSigned);
        if (pool.length === 0) return null;
      } else if (o.preferPending) {
        const pending = open.filter(m => !m.isAllSigned);
        if (pending.length > 0) pool = pending;
      }
      const wantPlate = String(o.plate || '').replace(/\D/g, '');
      if (wantPlate) {
        const pm = pool.filter(m => String(m.plate || '').replace(/\D/g, '') === wantPlate);
        if (pm.length > 0) pool = pm;
      }
      const tokens = extractRouteTokens(o.route || '');
      if (tokens.length > 0) {
        const scored = pool.map(m => {
          const nr = normHeb(m.route || '');
          let hits = 0;
          for (let i = 0; i < tokens.length; i++) {
            if (nr.includes(tokens[i])) hits++;
          }
          return { m, hits };
        }).filter(x => x.hits > 0);
        if (scored.length > 0) {
          scored.sort((a, b) => b.hits - a.hits || byNewest(a.m, b.m));
          return scored[0].m;
        }
      }
      return pool.slice().sort(byNewest)[0] || null;
    } catch (_) {
      return null;
    }
  }

  async function ensureMissionsReqCaptured() {
    const existing = window.__SB_QF_MISSIONS_REQ__;
    const hasCapturedReq = Boolean(existing && existing.url);
    const hasCachedList = Array.isArray(window.__SB_QF_LAST_MISSIONS__);
    if (hasCapturedReq && hasCachedList) return existing;
    if (!/smartbase\.digital\.idf\.il/i.test(location.hostname)) return existing || null;
    if (typeof window.fetch !== 'function') return existing || null;
    if (missionsBootstrapPromise) return missionsBootstrapPromise;
    if (Date.now() - lastMissionsBootstrapAt < 15000) return existing || null;
    lastMissionsBootstrapAt = Date.now();
    const apiUrl = (existing && existing.url) || 'https://smartbase.digital.idf.il/workcard/api/mission/getMissionsByUser';
    const authHdr = (existing && existing.authHeader) || window.__SB_QF_LAST_AUTH_HEADER__ || '';
    const reqBody = (existing && existing.body) || '{}';
    const headers = { 'Content-Type': 'application/json', 'Accept': 'application/json, text/plain, */*' };
    if (authHdr) headers['Authorization'] = authHdr;
    missionsBootstrapPromise = (async () => {
      try {
        try { sessRec('sigalert', 'fetching getMissionsByUser (not yet captured)'); } catch (_) {}
        const res = await window.fetch(apiUrl, {
          method: 'POST',
          credentials: 'include',
          headers,
          body: reqBody
        });
        if (res && res.ok && typeof res.clone === 'function') {
          try {
            const data = await res.clone().json();
            if (typeof window.__SB_QF_CACHE_MISSIONS_LIST__ === 'function') {
              window.__SB_QF_CACHE_MISSIONS_LIST__(apiUrl, data);
            }
            if (typeof window.__SB_QF_HARVEST_MISSION_NAMES__ === 'function') {
              window.__SB_QF_HARVEST_MISSION_NAMES__(apiUrl, data);
            }
          } catch (_) {}
        }
      } catch (_) {
      } finally {
        missionsBootstrapPromise = null;
      }
      try { syncSigAlertNative(); } catch (_) {}
      return window.__SB_QF_MISSIONS_REQ__ || { url: apiUrl, authHeader: authHdr, body: reqBody };
    })();
    return missionsBootstrapPromise;
  }

  function getNativeSignWatchState() {
    try {
      if (/smartbase\.digital\.idf\.il/i.test(location.hostname) &&
          window.AndroidTrip &&
          typeof window.AndroidTrip.getSignWatchState === 'function') {
        const parsed = JSON.parse(window.AndroidTrip.getSignWatchState());
        return parsed && typeof parsed === 'object' ? parsed : { active: false };
      }
    } catch (_) {}
    return { active: false };
  }

  function startPendingSignWatcher(overrideMeta) {
    const isExplicitMeta = overrideMeta && typeof overrideMeta === 'object' && typeof overrideMeta.preventDefault !== 'function';
    const meta = isExplicitMeta ? overrideMeta : extractOpenTicketMeta();
    if (meta.isFinished) {
      try { sessRec('sigalert', 'skip watch: ticket finished'); } catch (_) {}
      return;
    }
    if (meta.hasYesArrived) {
      handleAllSignedDetected(meta);
      return;
    }

    const listInfo = detectRequestsListTicketState();
    const safeListTid = !listInfo.hasYesArrived ? (listInfo.ticketId || '') : '';
    const safeListRoute = !listInfo.hasYesArrived ? (listInfo.route || '') : '';
    const isNative = /smartbase\.digital\.idf\.il/i.test(location.hostname) &&
      window.AndroidTrip &&
      typeof window.AndroidTrip.startSignWatch === 'function';

    const finishStart = () => {
      const cached = pickNewestMissionFromCache({
        ticketId: meta.ticketId || safeListTid || '',
        plate: meta.plate || '',
        route: meta.route || safeListRoute || '',
        preferPending: true
      });
      if (cached && cached.isClosed) {
        try { sessRec('sigalert', 'skip watch: mission closed id=' + cached.id); } catch (_) {}
        return;
      }
      const lastCreatedId = window.__SB_QF_LAST_CREATED_TICKET_ID__ || '';
      const lastCreatedMission = lastCreatedId ? pickNewestMissionFromCache({ ticketId: lastCreatedId }) : null;
      const allowLastCreated = Boolean(lastCreatedId && !meta.isOtherPersonsTicket && (!lastCreatedMission || !lastCreatedMission.isClosed));

      const tid = String(meta.ticketId || safeListTid || (cached && !cached.isClosed ? cached.id : '') || (allowLastCreated ? lastCreatedId : '') || '');
      const plateVal = String(meta.plate || (cached ? cached.plate : '') || (!meta.isOtherPersonsTicket ? (extState.selectedVehiclePlate || '') : '') || '');
      const routeVal = String(meta.route || safeListRoute || (cached ? cached.route : '') || (!meta.isOtherPersonsTicket && extState.quickOrigin && extState.quickDest ? `${extState.quickOrigin} ◄ ${extState.quickDest}` : '') || 'כרטיס עבודה');
      const odoVal = Number(meta.startOdo || (cached ? cached.startOdo : 0) || (!meta.isOtherPersonsTicket ? (extState.quickOdometer || '0').replace(/\D/g, '') : 0) || 0);
      const tUrl = tid
        ? `${location.origin}/#/task/${tid}`
        : (meta.ticketUrl || location.href);

      if (cached && cached.isAllSigned && (!tid || cached.id === tid)) {
        handleAllSignedDetected({ ticketId: tid, plate: plateVal, route: routeVal, startOdo: odoVal, ticketUrl: tUrl });
        return;
      }

      if (isNative) {
        const mReq = window.__SB_QF_MISSIONS_REQ__ || {};
        window.AndroidTrip.startSignWatch(JSON.stringify({
          ticketId: tid,
          plate: plateVal,
          route: routeVal,
          startOdo: odoVal,
          ticketUrl: String(tUrl || ''),
          apiUrl: mReq.url || 'https://smartbase.digital.idf.il/workcard/api/mission/getMissionsByUser',
          authHeader: mReq.authHeader || window.__SB_QF_LAST_AUTH_HEADER__ || '',
          requestBody: mReq.body || '{}'
        }));
        setSignWatchState({ active: false });
        renderTicketHud();
        showToast('⏳ מעקב חתימות ברקע הופעל — יתריע כולם חתמו גם במסך נעול!');
        return;
      }

      setSignWatchState({
        active: true,
        ticketUrl: tUrl,
        route: routeVal,
        plate: plateVal,
        startOdo: odoVal,
        ticketId: tid,
        startedAt: Date.now()
      });
      signWatchCountdown = 10;
      renderTicketHud();
      showToast('⏳ מעקב חתימות הופעל — רענון אוטומטי כל 10 שניות');
    };

    if (isNative) {
      const mReqNow = window.__SB_QF_MISSIONS_REQ__;
      const hasCapturedReq = Boolean(mReqNow && mReqNow.url);
      const hasKnownTid = Boolean(meta.ticketId || safeListTid || pickNewestMissionFromCache({ route: meta.route || safeListRoute || '', plate: meta.plate || '', preferPending: true }));
      if (!hasCapturedReq || !hasKnownTid) {
        if (signWatchArmInFlight) return;
        signWatchArmInFlight = true;
        return ensureMissionsReqCaptured()
          .then(() => { finishStart(); })
          .catch(() => { finishStart(); })
          .finally(() => { signWatchArmInFlight = false; });
      }
    }

    finishStart();
  }

  function stopPendingSignWatcher() {
    if (window.AndroidTrip && typeof window.AndroidTrip.stopSignWatch === 'function') {
      window.AndroidTrip.stopSignWatch();
    }
    setSignWatchState({ active: false });
    signWatchCountdown = 10;
    renderTicketHud();
    showToast('⏸️ מעקב החתימות נעצר');
  }

  function handleAllSignedDetected(meta) {
    setSignWatchState({ active: false });
    const trip = getLiveTripState();
    const tid = String((meta && (meta.ticketId || extractTicketIdFromUrl(meta.ticketUrl))) || extractTicketIdFromUrl(location.href) || '');
    const metaUrlTid = meta && meta.ticketUrl ? extractTicketIdFromUrl(meta.ticketUrl) : '';
    const finalUrl = tid
      ? (metaUrlTid === tid ? meta.ticketUrl : `${location.origin}/#/task/${tid}`)
      : ((meta && meta.ticketUrl) || location.href);
    const notifyKey = tid || finalUrl;
    if (allSignedNotifiedForUrl !== notifyKey) {
      allSignedNotifiedForUrl = notifyKey;
      playChime();
      if (window.AndroidTrip && typeof window.AndroidTrip.notifyAllSigned === 'function') {
        window.AndroidTrip.notifyAllSigned((meta && meta.route) || '', (meta && meta.plate) || '', finalUrl);
      }
      showToast('✅ כולם חתמו ("כן, הגעתי")! אפשר לצאת לנסיעה!');
    }
    if (!trip.active) {
      startLiveTripTracking({ ...meta, ticketId: tid, ticketUrl: finalUrl });
    }
  }

  function renderTicketHud() {
    if (!ticketHud) return;
    const meta = extractOpenTicketMeta();
    const listState = detectRequestsListTicketState();
    const nativeWatch = getNativeSignWatchState();
    const watch = nativeWatch.active ? nativeWatch : getSignWatchState();
    const trip = getLiveTripState();

    const showOnList = listState.onList && (listState.hasYesArrived || listState.hasPending);
    if (!trip.active && !watch.active && (!meta.isTicketPage || meta.isFinished) && !showOnList) {
      ticketHud.classList.remove('show');
      ticketHud.innerHTML = '';
      return;
    }

    const activeRoute = trip.route || meta.route || listState.route || 'כרטיס עבודה פעיל';
    const hasYes = meta.hasYesArrived || listState.hasYesArrived;
    const isPendingNow = meta.isPending || (!hasYes && listState.hasPending);

    let html = '';
    if (trip.active) {
      const estTxt = trip.estimatedOdo > 0 ? ` | מד: ${trip.estimatedOdo}` : '';
      html += `
        <div class="hud-row">
          <div>
            <div class="hud-title">🚗 בנסיעה • ${formatDurationMMSS(trip.elapsedSec)} • +${Number(trip.gpsKm || 0).toFixed(1)} ק"מ${escapeHtml(estTxt)}</div>
            <div class="hud-sub">${escapeHtml(activeRoute)}${trip.idleAlertShown ? ' • ⚠️ עצירה ממושכת!' : ''}</div>
          </div>
          <button id="hud-quick-close" type="button" class="hud-btn emerald">🏁 סגירה מהירה</button>
        </div>
      `;
    }

    if (watch.active) {
      let watchTitle = `⏳ ממתין לחתימות • רענון בעוד ${signWatchCountdown} שנ'`;
      if (nativeWatch.active) {
        const cntTxt = nativeWatch.totalCount > 0 ? ` (${nativeWatch.signedCount}/${nativeWatch.totalCount} חתמו)` : '';
        watchTitle = `⏳ ממתין לחתימות ברקע${cntTxt} • פעיל גם במסך נעול`;
      }
      html += `
        <div class="hud-row">
          <div class="hud-title">${watchTitle}</div>
          <button id="hud-stop-watch" type="button" class="hud-btn amber">⏸️ עצור</button>
        </div>
      `;
    }

    if ((meta.isTicketPage && !meta.isFinished) || showOnList) {
      const watchBtnLabel = /smartbase\.digital\.idf\.il/i.test(location.hostname) && window.AndroidTrip
        ? '⏳ הפעל התראת "כולם חתמו" (גם במסך נעול)'
        : '⏳ עקוב אחרי חתימות (10 שנ\')';
      html += `
        <div class="hud-actions">
          ${!watch.active && isPendingNow ? `<button id="hud-start-watch" type="button" class="hud-btn primary">${watchBtnLabel}</button>` : ''}
          ${!trip.active && hasYes ? `<button id="hud-start-trip" type="button" class="hud-btn emerald">🚗 התחל מעקב GPS</button>` : ''}
          ${!trip.active && hasYes ? `<button id="hud-quick-close-direct" type="button" class="hud-btn">🏁 סגירה מהירה</button>` : ''}
          ${findCosignButton() ? `<button id="hud-cosign" type="button" class="hud-btn primary">✍️ חתום עכשיו (בלי לשנות ק"מ)</button>` : ''}
        </div>
      `;
    }

    if (!html) {
      ticketHud.classList.remove('show');
      return;
    }
    ticketHud.innerHTML = html;
    ticketHud.classList.add('show');

    const qcBtn = ticketHud.querySelector('#hud-quick-close');
    if (qcBtn) qcBtn.addEventListener('click', () => openQuickCloseModal());
    const qcDirBtn = ticketHud.querySelector('#hud-quick-close-direct');
    if (qcDirBtn) qcDirBtn.addEventListener('click', () => openQuickCloseModal());
    const cosignBtn = ticketHud.querySelector('#hud-cosign');
    if (cosignBtn) cosignBtn.addEventListener('click', () => { cosignPendingTicket(); });
    const swBtn = ticketHud.querySelector('#hud-stop-watch');
    if (swBtn) swBtn.addEventListener('click', stopPendingSignWatcher);
    const stWatchBtn = ticketHud.querySelector('#hud-start-watch');
    if (stWatchBtn) stWatchBtn.addEventListener('click', () => startPendingSignWatcher());
    const stTripBtn = ticketHud.querySelector('#hud-start-trip');
    if (stTripBtn) {
      const startMeta = meta.isTicketPage ? meta : {
        route: listState.route || (extState.quickOrigin && extState.quickDest ? `${extState.quickOrigin} ◄ ${extState.quickDest}` : 'כרטיס עבודה'),
        plate: extState.selectedVehiclePlate || '',
        startOdo: Number((extState.quickOdometer || '0').replace(/\D/g, '') || 0),
        ticketId: listState.ticketId || ''
      };
      stTripBtn.addEventListener('click', () => startLiveTripTracking({ ...startMeta, ticketUrl: location.href }));
    }
  }

  // Warning only (never stops tracking): trip active but the ticket page shows no "כן, הגעתי", or the end-km dialog is open.
  let tripHintTicks = 0, tripHintKey = '';
  function checkTripEndHint(trip, meta) {
    try {
      if (!trip.active) { tripHintTicks = 0; return; }
      const key = String(trip.startTimeMs || trip.startMs || 'x');
      if (tripHintKey === key) return;                       // one hint per trip
      const endDlg = hasVisibleText('ק"מ סיום');
      const noYes = meta.isTicketPage && !meta.isFinished && !meta.hasYesArrived && !endDlg && !hasVisibleText('חתימה');
      tripHintTicks = (endDlg || noYes) ? tripHintTicks + 1 : 0;
      if (tripHintTicks < 6) return;                          // about 6 seconds in a row
      tripHintKey = key;
      tripHintTicks = 0;
      const box = shadow.getElementById('qf-assign-alert');
      if (!box) return;
      box.innerHTML = '';
      const m = document.createElement('div');
      m.textContent = 'נראה שהנסיעה נגמרה. להפסיק את מעקב הק"מ והזמן?';
      box.appendChild(m);
      const row = document.createElement('div'); row.className = 'hud-actions';
      const stop = document.createElement('button'); stop.type = 'button'; stop.className = 'hud-btn primary'; stop.textContent = 'הפסק מעקב';
      stop.addEventListener('click', () => { stopLiveTripTracking(); hideAssignAlert(); showToast('מעקב הנסיעה הופסק'); });
      const keep = document.createElement('button'); keep.type = 'button'; keep.className = 'hud-btn'; keep.textContent = 'המשך';
      keep.addEventListener('click', hideAssignAlert);
      row.appendChild(stop); row.appendChild(keep); box.appendChild(row);
      box.classList.add('show'); dock.classList.add('has-alert');   // no auto-open: the panel must not cover the end-km dialog buttons
      try { if (window.AndroidTrip && window.AndroidTrip.notifyText) window.AndroidTrip.notifyText('🏁 נראה שהנסיעה נגמרה', 'לפתוח את SmartBase ולהפסיק מעקב אם סיימת'); } catch (_) {}
    } catch (_) {}
  }

  // Auto-start guard: once per ticket id (a trip the user stopped is never restarted), never for finished/closed cards.
  function autoTripFromListOk(li) {
    try {
      if (extState.open || cosignInProgress || isAutopilotRunning || quickCloseInProgress) return false;
      const yesBtn = findYesArrivedButton({ strict: false });
      const card = yesBtn ? (findEnclosingTicketCard(yesBtn, [yesBtn]) || yesBtn.parentElement) : null;
      const cardTxt = card ? String(card.innerText || card.textContent || '') : '';
      if (!card || FINISHED_TICKET_TEXT_RE.test(stripStepperStageLabels(cardTxt))) return false;
      let cardId = String(extractCardTicketId(card, yesBtn) || '');
      if (li.ticketId && cardId && String(li.ticketId) !== cardId) return false;   // the signed card is not the one we looked at
      if (!cardId && !li.ticketId) {
        const cached = pickNewestMissionFromCache({ route: li.route || extractRouteFromCardText(cardTxt), preferPending: false });
        if (cached && !cached.isClosed && cached.isAllSigned) {
          cardId = cached.id;
          li.ticketId = cached.id;
          if (!li.route && cached.route) li.route = cached.route;
        }
      }
      const key = String(li.ticketId || cardId || '');
      if (!key) return false;                       // cannot identify the ticket: do not guess
      const cachedById = pickNewestMissionFromCache({ ticketId: key });
      if (cachedById && cachedById.isClosed) return false;
      const done = JSON.parse(localStorage.getItem('sbqf_autotrip_done') || '[]');
      if (done.indexOf(key) >= 0) return false;
      done.push(key);
      localStorage.setItem('sbqf_autotrip_done', JSON.stringify(done.slice(-30)));
      return true;
    } catch (_) { return false; }
  }

  function tickWatcherAndHud() {
    sigAlertDomFallback();
    autoStartSignWatchFromList();
    try { dock.classList.toggle('has-actions', ticketHud.classList.contains('show')); } catch (_) {}
    const meta = extractOpenTicketMeta();
    const listState = detectRequestsListTicketState();
    const nativeWatch = getNativeSignWatchState();
    const watch = nativeWatch.active ? nativeWatch : getSignWatchState();
    const trip = getLiveTripState();

    if (trip.active && !window.AndroidTrip) {
      startBrowserTripWatcher();
    }
    if (trip.active && getSignWatchState().active) {
      setSignWatchState({ active: false });
    }

    checkTripEndHint(trip, meta);
    const watchYesCand = (watch.active && !meta.isTicketPage)
      ? findYesArrivedCandidate({
        ticketId: watch.ticketId || '',
        route: watch.route || '',
        plate: watch.plate || '',
        strict: true,
        requireMatch: true
      })
      : null;
    const watchYesMatch = watch.active
      ? (meta.isTicketPage
        ? (!meta.isFinished && meta.hasYesArrived)
        : Boolean(watchYesCand && watchYesCand.btn))
      : false;

    if ((meta.isTicketPage && !meta.isFinished && meta.hasYesArrived) || (watch.active && watchYesMatch)) {
      if (watch.active || !trip.active) {
        let effMeta = meta;
        if (!meta.isTicketPage) {
          const matchedBtn = watchYesCand && watchYesCand.btn ? watchYesCand.btn : null;
          const matchedCard = matchedBtn ? (findEnclosingTicketCard(matchedBtn, [matchedBtn]) || matchedBtn.parentElement) : null;
          const matchedRoute = matchedCard ? extractRouteFromCardText(matchedCard.innerText || matchedCard.textContent || '') : '';
          const matchedTid = matchedCard ? extractCardTicketId(matchedCard, matchedBtn) : '';
          effMeta = {
            ...watch,
            route: watch.route || matchedRoute || '',
            plate: watch.plate || '',
            ticketId: watch.ticketId || matchedTid || ''
          };
        }
        handleAllSignedDetected(effMeta);
      }
    } else if (!trip.active && !watch.active && listState.onList && listState.hasYesArrived && autoTripFromListOk(listState)) {
      // everyone already signed but no watch was running (app opened late / watch expired): start tracking anyway
      handleAllSignedDetected({ ...listState, ticketUrl: listState.ticketId ? `${location.origin}/#/task/${listState.ticketId}` : location.href });
      try { sessRec('sigalert', 'auto-started trip from list (all signed)'); } catch (_) {}
    } else if (meta.isTicketPage && meta.isFinished && watch.active) {
      if (nativeWatch.active && window.AndroidTrip && typeof window.AndroidTrip.stopSignWatch === 'function') {
        window.AndroidTrip.stopSignWatch();
      }
      setSignWatchState({ active: false });
    } else if (!nativeWatch.active && watch.active && !extState.open) {
      const watchOnList = watch.ticketUrl && watch.ticketUrl.includes('/home/requests');
      const curHash = location.hash || '';
      const awayFromTicket = !meta.isTicketPage && !listState.onList && watch.ticketUrl && watch.ticketUrl.includes('#/') && curHash !== watch.ticketUrl.slice(watch.ticketUrl.indexOf('#/'));
      if (awayFromTicket && !watchOnList) {
        setSignWatchState({ active: false });
      } else {
        signWatchCountdown -= 1;
        if (signWatchCountdown <= 0) {
          signWatchCountdown = 10;
          if (typeof window.__SIM_REFRESH_TICKET__ === 'function') {
            window.__SIM_REFRESH_TICKET__();
          } else {
            location.reload();
          }
        }
      }
    }
    syncTripTabBadge();
    renderTicketHud();
    if (extState.open && extState.tab === 'trip') {
      updateTripTabLiveStats();
    }
  }

  function wireSignaturePad(canvas, onChange) {
    const strokes = (Array.isArray(appData.signature) ? appData.signature : []).map(s => s.slice());
    const ctx = canvas.getContext('2d');
    const resize = () => {
      const dpr = window.devicePixelRatio || 1;
      const rect = canvas.getBoundingClientRect();
      canvas.width = Math.max(1, rect.width * dpr);
      canvas.height = Math.max(1, rect.height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      redraw();
    };
    const redraw = () => {
      const rect = canvas.getBoundingClientRect();
      ctx.clearRect(0, 0, rect.width, rect.height);
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 2.4;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (const s of strokes) {
        if (!s.length) continue;
        ctx.beginPath();
        ctx.moveTo(s[0][0] * rect.width, s[0][1] * rect.height);
        for (let i = 1; i < s.length; i++) ctx.lineTo(s[i][0] * rect.width, s[i][1] * rect.height);
        if (s.length === 1) ctx.lineTo(s[0][0] * rect.width + 0.5, s[0][1] * rect.height + 0.5);
        ctx.stroke();
      }
    };
    let current = null;
    const pt = e => {
      const rect = canvas.getBoundingClientRect();
      return [
        Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
        Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height))
      ].map(v => Math.round(v * 1000) / 1000);
    };
    canvas.addEventListener('pointerdown', e => {
      e.preventDefault();
      try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
      current = [pt(e)];
      strokes.push(current);
      redraw();
    });
    canvas.addEventListener('pointermove', e => {
      if (!current) return;
      e.preventDefault();
      current.push(pt(e));
      redraw();
    });
    const end = () => { if (current) { current = null; onChange && onChange(strokes); } };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
    requestAnimationFrame(resize);
    return {
      clear() { strokes.length = 0; redraw(); onChange && onChange(strokes); },
      get() { return strokes.filter(s => s.length > 0); }
    };
  }

  // ---- SmartBase refuses a vehicle / crew member that is already in another open ticket ----
  // Real wording (red text under the field on stage 2):
  //   vehicle:   "הרכב נמצא כרגע במשימה ולכן לא ניתן לשבץ אותו"
  //   driver:    "לא ניתן לשבץ הנהג במשימה אחרת"
  //   commander: "לא ניתן לשבץ מפקד המשימה במשימה אחרת"
  function detectAssignErrors() {
    const found = [];
    const seen = new Set();
    const els = Array.from(document.querySelectorAll('p, span, div, small, li, [role="alert"]'));
    for (const el of els) {
      if (el.closest('#sb-qf-host') || el.children.length > 2 || !isVisible(el)) continue;
      const txt = String(el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!txt || txt.length > 120) continue;
      let kind = '';
      if (/נמצא כרגע במשימה/.test(txt)) kind = 'vehicle';
      else if (/לא ניתן לשבץ (את )?הנהג/.test(txt)) kind = 'driver';
      else if (/לא ניתן לשבץ (את )?מפקד (ה)?משימה/.test(txt)) kind = 'cmd';
      else if (/לא ניתן לשבץ|במשימה אחרת/.test(txt) && (el.matches('.Mui-error, [role="alert"], .MuiFormHelperText-root') || (el.className && /error/i.test(String(el.className))))) kind = 'other';
      if (!kind || seen.has(kind + txt)) continue;
      seen.add(kind + txt);
      found.push({ kind, text: txt });
    }
    return found;
  }

  function describeAssignErrors(errs) {
    const nameOf = (id) => {
      const clean = String(id || '').replace(/\D/g, '');
      const p = (appData.people || []).find(x => x && String(x.id || '').replace(/\D/g, '') === clean);
      const nm = p && p.name && !isPlaceholderPersonName(p) ? p.name : '';
      return (nm ? nm + ' ' : '') + (clean ? '(' + maskIdNumber(clean) + ')' : '');
    };
    const lines = [];
    for (const e of errs) {
      if (e.kind === 'vehicle') lines.push('הרכב ' + (function () { const pl = String(extState.selectedVehiclePlate || ''); const v = (appData.vehicles || []).find(x => x && String(x.plate || '') === pl); return v && v.name && v.name !== 'רכב' ? v.name + ' (' + pl + ')' : pl; })() + ' כבר נמצא במשימה פתוחה אצל מישהו אחר');
      else if (e.kind === 'driver') lines.push('הנהג ' + nameOf(extState.driverChoice === 'me' ? (appData.myId || '') : extState.driverChoice === 'person' ? (extState.driverPersonId === '__NEW__' ? extState.driverCustomId : extState.driverPersonId) : '') + ' כבר רשום במשימה אחרת');
      else if (e.kind === 'cmd') lines.push('מפקד המשימה ' + nameOf(extState.cmdChoice === 'me' ? (appData.myId || '') : extState.cmdChoice === 'person' ? (extState.cmdPersonId === '__NEW__' ? extState.cmdCustomId : extState.cmdPersonId) : '') + ' כבר רשום במשימה אחרת');
      else lines.push('SmartBase מסרב: ' + maskIdRunsInText(e.text).slice(0, 80));
    }
    return lines.map(s => s.replace(/\s+/g, ' ').trim());
  }

  function showAssignAlert(lines) {
    const box = shadow.getElementById('qf-assign-alert');
    if (!box) return;
    box.innerHTML = '';
    const head = document.createElement('div');
    head.textContent = '🚫 לא ניתן לפתוח את הכרטיס';
    box.appendChild(head);
    lines.forEach(l => { const d = document.createElement('div'); d.textContent = '• ' + l; box.appendChild(d); });
    const hint = document.createElement('div');
    hint.textContent = 'צריך לסגור את הכרטיס/המשימה האחרת (או להחליף רכב/איש צוות) ואז ללחוץ "נסה שוב".';
    box.appendChild(hint);
    const row = document.createElement('div');
    row.className = 'hud-actions';
    const retry = document.createElement('button');
    retry.type = 'button'; retry.className = 'hud-btn primary'; retry.textContent = 'נסה שוב';
    retry.addEventListener('click', () => { hideAssignAlert(); setBubbleOpen(false); setTimeout(() => { runFullAutopilot(); }, 200); });
    const close = document.createElement('button');
    close.type = 'button'; close.className = 'hud-btn'; close.textContent = 'סגור';
    close.addEventListener('click', hideAssignAlert);
    row.appendChild(retry); row.appendChild(close);
    box.appendChild(row);
    box.classList.add('show');
    dock.classList.add('has-alert');
    setBubbleOpen(true);
  }
  function hideAssignAlert() {
    try { if (window.__qfAssignNavTimer) { clearTimeout(window.__qfAssignNavTimer); window.__qfAssignNavTimer = 0; } } catch (_) {}
    const box = shadow.getElementById('qf-assign-alert');
    if (box) { box.classList.remove('show'); box.innerHTML = ''; }
    dock.classList.remove('has-alert');
  }

  async function handleAssignErrors(errs) {
    const lines = describeAssignErrors(errs);
    try { sessRec('assign-error', errs.map(e => e.kind + ':' + maskIdRunsInText(e.text)).join(' | ').slice(0, 300)); } catch (_) {}
    apTrace('assignError:' + errs.map(e => e.kind).join(','));
    showToast('🚫 ' + lines[0]);
    try {
      if (window.AndroidTrip && typeof window.AndroidTrip.notifyText === 'function') {
        window.AndroidTrip.notifyText('🚫 לא ניתן לפתוח כרטיס', lines.join(' • '));
      }
    } catch (_) {}
    showAssignAlert(lines);
    // back to the tickets list so he can see which open ticket blocks it; nothing is retried automatically
    try { if (window.__qfAssignNavTimer) clearTimeout(window.__qfAssignNavTimer); } catch (_) {}
    window.__qfAssignNavTimer = setTimeout(() => {
      window.__qfAssignNavTimer = 0;
      try { window.location.hash = '#/home/requests'; } catch (_) {}
    }, 900);
  }

  async function runFullAutopilot() {
    if (isAutopilotRunning) return;
    window.__SB_QF_AP_ABORT__ = false;
    hideAssignAlert();
    window.__SB_QF_FINAL_OPEN_TS__ = 0;

    const cleanOrigin = extState.quickOrigin.trim();
    const cleanStop = extState.quickStop.trim();
    const cleanDest = extState.quickDest.trim();

    if (!cleanOrigin || !cleanDest) {
      extState.step = 1;
      render();
      showToast('יש למלא מוצא ויעד בשלב 1');
      return;
    }

    // Persist route, recency lists & purpose once for the full ticket
    const savedIdx = autoSaveRouteIfNew(cleanOrigin, cleanStop, cleanDest, extState.quickPurpose, extState.quickTripType);
    if (savedIdx !== null) extState.selectedRouteIdx = String(savedIdx);
    recordPurposeUsage(extState.quickPurpose);
    recordPlaceUsage(cleanOrigin);
    if (cleanStop) recordPlaceUsage(cleanStop);
    recordPlaceUsage(cleanDest);
    if (extState.selectedVehiclePlate) {
      recordVehicleUsage(extState.selectedVehiclePlate, extState.newVehicleNickname);
      extState.newVehicleNickname = '';
      extState.pendingNicknamePlate = '';
    }
    const syncCrewRolePending = (choice, pid, cid, roleKey, roleLabel) => {
      if (choice !== 'person') {
        clearPendingNameLookupForRole(roleKey);
        return;
      }
      const id = String(pid === '__NEW__' ? cid : pid || '').replace(/\D/g, '').slice(0, 9);
      if (id.length !== 9) return;
      recordPersonUsage(id);
      const existing = (appData.people || []).find(p => p && String(p.id || '').replace(/\D/g, '') === id);
      if (!existing || isPlaceholderPersonName(existing)) {
        registerPersonIdForAutoName(id, roleKey, roleLabel);
      } else {
        clearPendingNameLookupForRole(roleKey);
      }
    };
    syncCrewRolePending(extState.driverChoice, extState.driverPersonId, extState.driverCustomId, 'driver', 'נהג');
    syncCrewRolePending(extState.cmdChoice, extState.cmdPersonId, extState.cmdCustomId, 'cmd', 'מפקד משימה');
    syncCrewRolePending(extState.dispChoice, extState.dispPersonId, extState.dispCustomId, 'disp', 'מפקד משלח');

    isAutopilotRunning = true;
    window.__SB_QF_AUTOPILOT_TRACE__ = [];
    closeDrawer();
    let assignHits = 0;
    const assignWatch = setInterval(() => {
      try {
        if (window.__SB_QF_AP_ABORT__ || detectCurrentPageStep() !== 2) { assignHits = 0; return; }
        const errs = detectAssignErrors();
        assignHits = errs.length ? assignHits + 1 : 0;
        if (assignHits >= 2) {            // same error on two reads in a row: real, not a flicker
          window.__SB_QF_AP_ABORT__ = true;
          handleAssignErrors(errs);
        }
      } catch (_) {}
    }, 450);

    try {
      let pageStep = detectCurrentPageStep();
      apTrace('start:step=' + pageStep);

      if (pageStep === 0) {
        showToast('⚡ פותח כרטיס עבודה חדש...');
        const opened = await ensureOnWorkTicketStep1();
        apTrace('opened=' + Boolean(opened));
        if (!opened) {
          showToast('לא הצלחתי לפתוח כרטיס אוטומטית — פתח ידנית ונסה שוב');
          return;
        }
        pageStep = 1;
      }

      if (pageStep === 1) {
        showToast('⚡ ממלא שלב 1/3 (מסלול, עצירה ומטרה)...');
        const ok1 = await executeStep1OnPage();
        apTrace('ok1=' + Boolean(ok1));
        if (!ok1 && !(await waitForCondition(() => detectCurrentPageStep() >= 2, 5000, 200))) {
          apTrace('abort:step1');
          showToast('שלב 1 מולא — בדוק את השדות ולחץ המשך');
          return;
        }
        pageStep = 2;
      }

      if (pageStep === 2) {
        showToast('⚡ ממלא שלב 2/3 (רכב, צוות ומשלח)...');
        const ok2 = await executeStep2OnPage();
        apTrace('ok2=' + Boolean(ok2));
        if (window.__SB_QF_AP_ABORT__) return;
        if (!ok2 && !(await waitForCondition(() => {
          return detectCurrentPageStep() === 3 || hasVisibleText('שמרנו את המשימה שלך');
        }, 6000, 200))) {
          if (window.__SB_QF_AP_ABORT__) return;
          apTrace('abort:step2');
          showToast('שלב 2 מולא — בדוק את השדות ולחץ המשך');
          return;
        }
        pageStep = 3;
      }

      if (pageStep === 3) {
        apTrace('runStep3');
        showToast('⚡ מאשר שלב 3/3 ופותח חתימה...');
        await executeStep3OnPage();
        apTrace('doneStep3');
        try { await finishSavedDialogAndOpenFirstTicket(); } catch (e) { apTrace('finalOpenErr:' + String((e && e.message) || e).slice(0, 40)); }
      }
    } catch (err) {
      apTrace('catch:' + String((err && err.message) || err).slice(0, 60));
      showToast('שגיאה במילוי: ' + String((err && err.message) || err).slice(0, 80));
    } finally {
      clearInterval(assignWatch);
      window.__SB_QF_AP_ABORT__ = false;
      isAutopilotRunning = false;
    }
  }

  function wireAutocomplete({ inputEl, listEl, clearEl, rowEl, clearOnTap = false, sticky = false, typedOk = null, getItems, onSelect, onInputRaw, getCommittedSnapshot, onRestore, isCommitted, maxItems = 15 }) {
    if (!inputEl || !listEl) return;
    let visibleItems = [];
    let hasCommittedValue = Boolean(clearOnTap && inputEl.value && inputEl.value.trim().length > 0);
    let lastCommittedDisplay = hasCommittedValue ? inputEl.value : '';
    let lastCommittedSnapshot = (hasCommittedValue && typeof getCommittedSnapshot === 'function')
      ? getCommittedSnapshot()
      : null;

    // Sticky mode (crew fields): a picked person is only changed by a NEW pick (or a valid new 9-digit ID).
    // Tapping/focusing never clears it; typing only searches; leaving the field without a pick restores it.
    let stickyDisplay = (sticky && inputEl.value && inputEl.value.trim()) ? inputEl.value : '';
    let stickyTyped = false;
    let stickySnapshot = (sticky && typeof getCommittedSnapshot === 'function') ? getCommittedSnapshot() : null;
    const isPure9 = v => { const t = String(v || '').trim(); return /^[\d\s-]{9,13}$/.test(t) && t.replace(/\D/g, '').length === 9; };
    const isTypedOk = typeof typedOk === 'function' ? typedOk : isPure9;

    const syncClearBtn = () => {
      if (clearEl) clearEl.classList.toggle('show', Boolean(inputEl.value && inputEl.value.length > 0));
    };

    const scoreItem = (item, nq) => {
      if (!nq) return item.isRecent ? 0 : 1;
      const fields = [item.label, item.value, item.searchText].filter(Boolean).map(normHeb);
      let best = 99;
      for (const f of fields) {
        if (f.startsWith(nq)) best = Math.min(best, 0);
        else if (f.includes(' ' + nq)) best = Math.min(best, 1);
        else if (f.includes(nq)) best = Math.min(best, 2);
      }
      return best;
    };

    let stickyBrowseAll = false;
    const renderList = (openList) => {
      const raw = (sticky && stickyBrowseAll) ? '' : (inputEl.value || '');
      const nq = normHeb(raw);
      const all = getItems(raw) || [];
      const ranked = all
        .map((item, idx) => ({ item, rank: scoreItem(item, nq), idx }))
        .filter(x => x.rank < 99)
        .sort((a, b) => {
          if (a.rank !== b.rank) return a.rank - b.rank;
          if (Boolean(b.item.isRoleMatch) !== Boolean(a.item.isRoleMatch)) return b.item.isRoleMatch ? 1 : -1;
          if (Boolean(b.item.isRecent) !== Boolean(a.item.isRecent)) return b.item.isRecent ? 1 : -1;
          return a.idx - b.idx;
        })
        .slice(0, maxItems)
        .map(x => x.item);

      visibleItems = ranked;
      if (ranked.length === 0) {
        listEl.innerHTML = `<div class="ac-empty">אין התאמות — ניתן להמשיך להזנה ידנית</div>`;
      } else {
        listEl.innerHTML = ranked.map((it, i) => `
          <button type="button" class="ac-item" data-ac-idx="${i}">
            <span class="ac-main">${it.isRecent ? '🕒 ' : ''}${escapeHtml(it.label)}</span>
            ${it.badge ? `<span class="ac-badge">${escapeHtml(it.badge)}</span>` : (it.sub ? `<span class="ac-sub">${escapeHtml(it.sub)}</span>` : '')}
          </button>
        `).join('');
      }
      if (openList) listEl.classList.add('open');
      if (listEl.classList.contains('open')) { acActivePositioner = () => { if (listEl.isConnected !== false && listEl.classList.contains('open')) positionList(); }; positionList(); }
    };

    // Keep the list inside the visible area (above the on-screen keyboard); flip up when there is little room below.
    const positionList = () => {
      try {
        const anchor = rowEl || inputEl;
        const vv = window.visualViewport;
        const vvTop = vv ? (vv.offsetTop || 0) : 0;
        const vvBottom = vv ? (vvTop + vv.height) : window.innerHeight;
        const clipEl = listEl.closest ? listEl.closest('.body') : null;
        const clipRect = clipEl && clipEl.getBoundingClientRect ? clipEl.getBoundingClientRect() : null;
        const visTop = clipRect ? Math.max(vvTop, clipRect.top) : vvTop;
        const visBottom = clipRect ? Math.min(vvBottom, clipRect.bottom) : vvBottom;
        const rect = anchor.getBoundingClientRect();
        const below = visBottom - rect.bottom - 8;
        const above = rect.top - visTop - 8;
        const wantUp = below < 140 && above > below && above >= 72;
        const maxH = wantUp ? Math.max(48, Math.min(205, Math.floor(above))) : Math.max(96, Math.min(205, Math.floor(Math.max(below, 96))));
        listEl.style.maxHeight = maxH + 'px';
        listEl.classList.toggle('up', wantUp);
      } catch (_) {}
    };

    const clearAndOpen = () => {
      if (clearOnTap && hasCommittedValue && inputEl.value && inputEl.value.trim().length > 0) {
        lastCommittedDisplay = inputEl.value;
        if (typeof getCommittedSnapshot === 'function') {
          lastCommittedSnapshot = getCommittedSnapshot();
        }
      }
      inputEl.value = '';
      hasCommittedValue = false;
      syncClearBtn();
      onSelect && onSelect(null);
      renderList(true);
    };

    let lastPickTs = 0;
    const pickIdx = (idx) => {
      const now = Date.now();
      if (now - lastPickTs < 250) return;
      const chosen = visibleItems[idx];
      if (!chosen) return;
      lastPickTs = now;
      acSwallowClicksUntil = now + 450;
      sessRec('ac_pick', (inputEl.id || '?') + ' idx=' + idx);
      inputEl.value = chosen.displayValue !== undefined ? chosen.displayValue : chosen.value;
      if (sticky) { stickyDisplay = inputEl.value; stickyTyped = false; stickyBrowseAll = false; }
      
      hasCommittedValue = Boolean(clearOnTap && inputEl.value && inputEl.value.trim().length > 0);
      listEl.classList.remove('open');
      syncClearBtn();
      onSelect && onSelect(chosen);
      if (sticky && typeof getCommittedSnapshot === 'function') stickySnapshot = getCommittedSnapshot();
      if (clearOnTap && hasCommittedValue) {
        lastCommittedDisplay = inputEl.value;
        if (typeof getCommittedSnapshot === 'function') {
          lastCommittedSnapshot = getCommittedSnapshot();
        }
      }
    };

    // Do NOT pick on pointerdown: the list closes right away and the finger-up click then lands on the
    // button underneath (back / next / step chip), and a scroll gesture would pick a random row.
    // pointerdown only keeps focus in the input (no blur), the pick happens on the click itself.
    listEl.addEventListener('pointerdown', e => {
      const btn = e.target && e.target.closest ? e.target.closest('[data-ac-idx]') : null;
      if (!btn) return;
      if (typeof e.preventDefault === 'function') e.preventDefault();
    });

    listEl.addEventListener('click', e => {
      const btn = e.target.closest('[data-ac-idx]');
      if (!btn) return;
      pickIdx(Number(btn.getAttribute('data-ac-idx')));
    });

    if (sticky) {
      const openBrowse = () => {
        stickyBrowseAll = !stickyTyped;
        renderList(true);
        try { if (!stickyTyped && typeof inputEl.select === 'function') inputEl.select(); } catch (_) {}
      };
      inputEl.addEventListener('focus', openBrowse);
      inputEl.addEventListener('click', openBrowse);
      if (rowEl && rowEl !== inputEl) {
        rowEl.addEventListener('click', e => {
          if (e.target === inputEl) return;
          inputEl.focus();
          openBrowse();
        });
      }
      inputEl.addEventListener('input', () => {
        stickyTyped = true;
        stickyBrowseAll = false;
        syncClearBtn();
        if (isTypedOk(inputEl.value) && onInputRaw) onInputRaw(inputEl.value);
        renderList(true);
      });
      inputEl.addEventListener('blur', () => {
        if (stickyTyped) {
          const typedIdCommitted = isTypedOk(inputEl.value) && (typeof isCommitted === 'function' ? Boolean(isCommitted()) : true);
          if (typedIdCommitted) {
            if (isTypedOk === isPure9) inputEl.value = String(inputEl.value).replace(/\D/g, '');
            stickyDisplay = inputEl.value;
            if (typeof getCommittedSnapshot === 'function') stickySnapshot = getCommittedSnapshot();
          } else {
            inputEl.value = stickyDisplay;
            if (typeof onRestore === 'function' && stickySnapshot) onRestore(stickySnapshot);
          }
        }
        stickyTyped = false;
        stickyBrowseAll = false;
        syncClearBtn();
        setTimeout(() => listEl.classList.remove('open'), 160);
      });
      if (clearEl) {
        clearEl.addEventListener('pointerdown', e => e.preventDefault());
        clearEl.addEventListener('click', () => {
          inputEl.value = '';
          stickyDisplay = '';
          stickyTyped = false;
          syncClearBtn();
          onSelect && onSelect(null);
          inputEl.focus();
          openBrowse();
        });
      }
      syncClearBtn();
      return;
    }

    if (clearOnTap) {
      inputEl.addEventListener('pointerdown', () => {
        if (hasCommittedValue) clearAndOpen();
      });
      inputEl.addEventListener('click', () => {
        if (hasCommittedValue) clearAndOpen();
        else renderList(true);
      });
      if (rowEl && rowEl !== inputEl) {
        rowEl.addEventListener('click', e => {
          if (e.target === inputEl) return;
          if (hasCommittedValue) clearAndOpen();
          else renderList(true);
          inputEl.focus();
        });
      }
    }

    inputEl.addEventListener('focus', () => {
      if (clearOnTap && hasCommittedValue) {
        clearAndOpen();
        return;
      }
      syncClearBtn();
      renderList(true);
    });

    inputEl.addEventListener('input', () => {
      hasCommittedValue = false;
      syncClearBtn();
      onInputRaw && onInputRaw(inputEl.value);
      renderList(true);
    });

    inputEl.addEventListener('blur', () => {
      if (clearOnTap) {
        const curTrim = String(inputEl.value || '').trim();
        const committedNow = curTrim.length > 0 && (typeof isCommitted === 'function' ? Boolean(isCommitted()) : true);
        if (committedNow) {
          hasCommittedValue = true;
          lastCommittedDisplay = inputEl.value;
          if (typeof getCommittedSnapshot === 'function') {
            lastCommittedSnapshot = getCommittedSnapshot();
          }
        } else if (lastCommittedDisplay) {
          inputEl.value = lastCommittedDisplay;
          hasCommittedValue = true;
          if (typeof onRestore === 'function') {
            onRestore(lastCommittedSnapshot);
          }
          syncClearBtn();
        } else {
          inputEl.value = '';
          hasCommittedValue = false;
          syncClearBtn();
        }
      }
      setTimeout(() => listEl.classList.remove('open'), 160);
    });

    if (clearEl) {
      clearEl.addEventListener('pointerdown', e => e.preventDefault());
      clearEl.addEventListener('click', () => {
        clearAndOpen();
        inputEl.focus();
      });
    }

    syncClearBtn();
  }

  // After a dropdown pick, ignore stray clicks on navigation buttons for a short moment (ghost clicks).
  let acSwallowClicksUntil = 0;
  let acActivePositioner = null;
  try {
    if (window.visualViewport && typeof window.visualViewport.addEventListener === 'function') {
      const onVv = () => { if (typeof acActivePositioner === 'function') acActivePositioner(); };
      window.visualViewport.addEventListener('resize', onVv);
      window.visualViewport.addEventListener('scroll', onVv);
    }
  } catch (_) {}
  const acClickSwallowed = () => {
    const sw = Date.now() < acSwallowClicksUntil;
    if (sw) sessRec('ghost_click_swallowed', '');
    return sw;
  };

  function renderStep1() {
    const sortedPurposes = getSortedTripPurposes();
    const recentPurposes = getRecentPurposes();
    const recentPurposeSet = new Set(recentPurposes.map(x => x.value));
    const recentPurposeChips = recentPurposes.map(x => x.value);

    bodyEl.innerHTML = `
      <div class="card accent">
        <div class="row">
          <label class="lbl" style="margin:0;">מסלול קבוע</label>
          <span style="font-size:11px;font-weight:700;color:#a5b4fc;">נשמר אוטומטית</span>
        </div>

        <select id="ext-sel-route" class="select">
          <option value="">-- מסלול חדש / הזנה ידנית --</option>
          ${appData.routes.map((r, idx) => `<option value="${idx}" ${String(extState.selectedRouteIdx) === String(idx) ? 'selected' : ''}>${escapeHtml(r.name)}</option>`).join('')}
        </select>

        <div class="grid-2">
          <div>
            <label class="sub-lbl">מוצא (הקלד לחיפוש)</label>
            <div class="ac-wrap">
              <div class="ac-input-wrap">
                <input id="ext-q-origin" class="input ac-input" type="text" autocomplete="off" value="${escapeHtml(extState.quickOrigin)}" placeholder="למשל: בית הלל / כר..." />
              </div>
              <div id="ext-q-origin-list" class="ac-list"></div>
            </div>
          </div>
          <div>
            <label class="sub-lbl">יעד (הקלד לחיפוש)</label>
            <div class="ac-wrap">
              <div class="ac-input-wrap">
                <input id="ext-q-dest" class="input ac-input" type="text" autocomplete="off" value="${escapeHtml(extState.quickDest)}" placeholder="למשל: כרמיאל / צ..." />
              </div>
              <div id="ext-q-dest-list" class="ac-list"></div>
            </div>
          </div>
        </div>

        <div>
          <label class="sub-lbl" style="color:var(--emerald-border);">עצירה בדרך (עריכה והשלמה — השאר ריק אם אין)</label>
          <div class="ac-wrap">
            <div class="ac-input-wrap">
              <input id="ext-q-stop" class="input stop-edit ac-input" type="text" autocomplete="off" value="${escapeHtml(extState.quickStop)}" placeholder="למשל: חצור / מרחב צפון" />
            </div>
            <div id="ext-q-stop-list" class="ac-list"></div>
          </div>
        </div>
      </div>

      <div class="card">
        <label class="lbl" style="margin:0;">מטרת הנסיעה (האחרונות בראש)</label>
        <select id="ext-q-purpose" class="select">
          ${sortedPurposes.map(p => {
            const label = recentPurposeSet.has(p) ? `🕒 ${p}` : p;
            return `<option value="${escapeHtml(p)}" ${extState.quickPurpose === p ? 'selected' : ''}>${escapeHtml(label)}</option>`;
          }).join('')}
        </select>
        ${recentPurposeChips.length ? `
          <div class="quick-chips" data-recents-for="purpose">
            ${recentPurposeChips.map(p => `
              <button type="button" data-q-purpose-chip="${escapeHtml(p)}" class="q-chip ${extState.quickPurpose === p ? 'active' : ''}">
                🕒 ${escapeHtml(p)}
              </button>
            `).join('')}
          </div>
        ` : ''}
      </div>

      <div class="card">
        <span class="lbl" style="margin:0;">סוג הנסיעה</span>
        <div class="grid-2">
          <button type="button" data-q-trip="נסיעה מנהלתית" class="pill-btn ${extState.quickTripType === 'נסיעה מנהלתית' ? 'active' : ''}">נסיעה מנהלתית</button>
          <button type="button" data-q-trip="נסיעה מבצעית" class="pill-btn ${extState.quickTripType === 'נסיעה מבצעית' ? 'active' : ''}">נסיעה מבצעית</button>
        </div>
      </div>

      <button id="ext-next-step1" type="button" class="run-btn">
        המשך לשלב 2: רכב וצוות ←
      </button>
    `;

    shadow.getElementById('ext-sel-route').addEventListener('change', e => {
      extState.selectedRouteIdx = e.target.value;
      if (e.target.value !== '') {
        const r = appData.routes[Number(e.target.value)];
        if (r) {
          extState.quickOrigin = r.origin || '';
          extState.quickStop = r.stop || '';
          extState.quickDest = r.dest || '';
          extState.quickPurpose = TRIP_PURPOSES.includes(r.purpose) ? r.purpose : 'תפקיד';
          extState.quickTripType = r.tripType || 'נסיעה מנהלתית';
          render();
        }
      }
    });

    wireAutocomplete({
      inputEl: shadow.getElementById('ext-q-origin'),
      listEl: shadow.getElementById('ext-q-origin-list'),
      sticky: true,
      typedOk: v => String(v || '').trim().length > 0,
      getItems: () => getAllPlaceCandidates(),
      onInputRaw: v => { extState.quickOrigin = v; },
      onSelect: item => { extState.quickOrigin = item ? item.value : ''; }
    });
    wireAutocomplete({
      inputEl: shadow.getElementById('ext-q-dest'),
      listEl: shadow.getElementById('ext-q-dest-list'),
      sticky: true,
      typedOk: v => String(v || '').trim().length > 0,
      getItems: () => getAllPlaceCandidates(),
      onInputRaw: v => { extState.quickDest = v; },
      onSelect: item => { extState.quickDest = item ? item.value : ''; }
    });
    wireAutocomplete({
      inputEl: shadow.getElementById('ext-q-stop'),
      listEl: shadow.getElementById('ext-q-stop-list'),
      sticky: true,
      typedOk: () => true, // the stop is optional: erasing it on purpose is allowed (no X button any more)
      getItems: () => getAllPlaceCandidates(),
      onInputRaw: v => { extState.quickStop = v; },
      onSelect: item => { extState.quickStop = item ? item.value : ''; }
    });

    shadow.getElementById('ext-q-purpose').addEventListener('change', e => {
      extState.quickPurpose = e.target.value;
      recordPurposeUsage(extState.quickPurpose);
      render();
    });

    shadow.querySelectorAll('[data-q-purpose-chip]').forEach(btn => {
      btn.addEventListener('click', () => {
        extState.quickPurpose = btn.getAttribute('data-q-purpose-chip');
        recordPurposeUsage(extState.quickPurpose);
        render();
      });
    });

    shadow.querySelectorAll('[data-q-trip]').forEach(btn => {
      btn.addEventListener('click', () => {
        extState.quickTripType = btn.getAttribute('data-q-trip');
        render();
      });
    });

    shadow.getElementById('ext-next-step1').addEventListener('click', () => {
      if (!extState.quickOrigin.trim() || !extState.quickDest.trim()) {
        showToast('יש למלא לפחות מוצא ויעד');
        return;
      }
      extState.step = 2;
      render();
    });
  }

  function renderStep2() {
    const NEW_ID_VAL = '__NEW__';
    const sortedVehicles = getSortedVehicles();
    const recentVehChips = sortedVehicles.filter(v => v.recentTs > 0).slice(0, MAX_RECENTS);
    const sortedPeople = getSortedPeople();

    const formatVehicleDisplay = (plate) => {
      if (!plate) return '';
      const v = sortedVehicles.find(x => x.plate === plate);
      return v && v.name && v.name !== 'רכב' ? `${v.name} (${v.plate})` : plate;
    };

    const formatPersonDisplay = (personId, customId) => {
      if (personId === NEW_ID_VAL) return customId || '';
      if (!personId) return '';
      const p = sortedPeople.find(x => x.id === personId);
      return (p && !isPlaceholderPersonName(p)) ? `${p.name} (${p.id})` : personId;
    };

    const buildVehicleItems = (raw) => {
      const items = sortedVehicles.map(v => ({
        value: v.plate,
        label: v.name && v.name !== 'רכב' ? `${v.name} (${v.plate})` : v.plate,
        displayValue: v.name && v.name !== 'רכב' ? `${v.name} (${v.plate})` : v.plate,
        searchText: `${v.name || ''} ${v.plate}`,
        isRecent: v.recentTs > 0,
        badge: v.recentTs > 0 ? formatRelativeDay(v.recentTs) : ''
      }));
      const parsed = parseVehicleInput(raw);
      if (parsed.plate.length >= 4) {
        const existingVeh = (appData.vehicles || []).find(v => String(v.plate || '').trim() === parsed.plate);
        if (!existingVeh) {
          const disp = parsed.nickname ? `${parsed.nickname} (${parsed.plate})` : parsed.plate;
          items.push({
            value: parsed.plate,
            nickname: parsed.nickname,
            label: `➕ שמור ובחר רכב חדש: ${disp}`,
            displayValue: disp,
            searchText: `${String(raw || '').trim()} ${parsed.plate} ${parsed.nickname}`.trim(),
            isNewVehicle: true,
            badge: 'חדש'
          });
        } else if (parsed.nickname && (!existingVeh.name || existingVeh.name === 'רכב')) {
          const disp = `${parsed.nickname} (${parsed.plate})`;
          items.push({
            value: parsed.plate,
            nickname: parsed.nickname,
            label: `✏️ שמור כינוי לרכב ${parsed.plate}: ${parsed.nickname}`,
            displayValue: disp,
            searchText: `${String(raw || '').trim()} ${parsed.plate} ${parsed.nickname}`.trim(),
            isNewVehicle: true,
            badge: 'כינוי'
          });
        }
      }
      return items;
    };

    const personNeedsManualName = (idVal, customVal) => {
      const id = String(idVal === NEW_ID_VAL ? customVal : idVal || '').replace(/\D/g, '');
      if (id.length !== 9 || id === appData.myId) return false;
      const ex = (appData.people || []).find(p => p && String(p.id || '').replace(/\D/g, '') === id);
      return !ex || isPlaceholderPersonName(ex);
    };
    const buildPeopleItems = (raw, preferredRole) => {
      const livePeople = getSortedPeople();
      const canonicalPref = normalizeTeamRole(preferredRole);
      const qDigits = String(raw || '').replace(/\D/g, '');
      const items = livePeople.filter(p => !isPlaceholderPersonName(p) || (qDigits.length >= 3 && String(p.id || '').includes(qDigits))).map(p => {
        if (isPlaceholderPersonName(p)) {
          return {
            value: p.id,
            label: `ללא שם (${p.id})`,
            displayValue: p.id,
            searchText: `${p.id}`,
            isRecent: false,
            isRoleMatch: false,
            sub: 'אפשר להוסיף שם למטה'
          };
        }
        const teamRole = normalizeTeamRole(p.role) || '';
        const searchRole = teamRole || p.role || '';
        return {
          value: p.id,
          label: `${p.name} (${p.id})`,
          displayValue: `${p.name} (${p.id})`,
          searchText: `${p.name} ${p.id} ${searchRole}`,
          isRecent: p.isRecent,
          isRoleMatch: Boolean(canonicalPref && teamRole === canonicalPref),
          badge: teamRole || (p.isRecent ? formatRelativeDay(p.recentTs) : (p.role || ''))
        };
      });
      const digits = String(raw || '').replace(/\D/g, '');
      if (digits.length === 9 && !livePeople.some(p => p.id === digits)) {
        items.unshift({
          value: NEW_ID_VAL,
          customId: digits,
          label: `➕ השתמש בת"ז חדשה: ${digits}`,
          displayValue: digits,
          searchText: digits,
          sub: 'השם יישמר אוטומטית'
        });
      }
      return items;
    };

    const currentSavedVeh = (appData.vehicles || []).find(v => String(v.plate || '').trim() === String(extState.selectedVehiclePlate || '').trim());
    const showNickInputInitially = Boolean(
      extState.selectedVehiclePlate &&
      extState.selectedVehiclePlate.replace(/\D/g, '').length >= 4 &&
      (!currentSavedVeh || (extState.pendingNicknamePlate === extState.selectedVehiclePlate && (!currentSavedVeh.name || currentSavedVeh.name === 'רכב')))
    );

    bodyEl.innerHTML = `
      <div class="card">
        <div class="row">
          <label class="lbl" style="margin:0;">מספר הרכב</label>
          <span style="font-size:11px;font-weight:700;color:#a5b4fc;">האחרונים בראש</span>
        </div>
        <div class="ac-wrap">
          <div id="ext-veh-row" class="ac-input-wrap">
            <input id="ext-veh-search" class="input" type="text" autocomplete="off" value="${escapeHtml(formatVehicleDisplay(extState.selectedVehiclePlate))}" placeholder="הקלד כינוי רכב או ספרות (למשל: היילקס / 530)..." />
          </div>
          <div id="ext-veh-list" class="ac-list"></div>
        </div>
        <div id="ext-veh-nick-wrap" style="display:${showNickInputInitially ? 'block' : 'none'};">
          <input id="ext-veh-nickname" class="input" type="text" autocomplete="off" value="${escapeHtml(extState.newVehicleNickname || '')}" placeholder="כינוי לרכב החדש (למשל: היילקס לבן)..." />
        </div>
        ${recentVehChips.length ? `
          <div class="quick-chips" data-recents-for="vehicle">
            ${recentVehChips.map(v => `
              <button type="button" data-q-veh-chip="${escapeHtml(v.plate)}" class="q-chip ${extState.selectedVehiclePlate === v.plate ? 'active' : ''}">
                🕒 ${escapeHtml(v.name && v.name !== 'רכב' ? `${v.name} • ${v.plate}` : v.plate)} (${escapeHtml(formatRelativeDay(v.recentTs))})
              </button>
            `).join('')}
          </div>
        ` : ''}
      </div>

      <div class="card">
        <span class="lbl" style="margin:0;">נהג</span>
        <div class="grid-2">
          <button type="button" data-d-choice="me" class="pill-btn ${extState.driverChoice === 'me' ? 'active' : ''}">אני נהג</button>
          <button type="button" data-d-choice="person" class="pill-btn ${extState.driverChoice === 'person' ? 'active' : ''}">בחירת נהג</button>
        </div>
        ${extState.driverChoice === 'person' ? `
          <div class="ac-wrap">
            <div id="ext-drv-row" class="ac-input-wrap">
              <input id="ext-drv-search" class="input" type="text" autocomplete="off" value="${escapeHtml(formatPersonDisplay(extState.driverPersonId, extState.driverCustomId))}" placeholder="חפש לפי שם פרטי / משפחה / ת&quot;ז..." />
            </div>
            <div id="ext-drv-list" class="ac-list"></div>
          </div>
          <div id="ext-drv-name-wrap" style="display:${personNeedsManualName(extState.driverPersonId, extState.driverCustomId) ? 'block' : 'none'};">
            <input id="ext-drv-name" class="input" type="text" autocomplete="off" value="${escapeHtml(extState.driverCustomName || '')}" placeholder="שם מלא (רק אם SmartBase לא מכיר את הת&quot;ז)" />
          </div>
        ` : ''}
      </div>

      <div class="card">
        <span class="lbl" style="margin:0;">מפקד משימה</span>
        <div class="grid-2">
          <button type="button" data-c-choice="me" class="pill-btn ${extState.cmdChoice === 'me' ? 'active' : ''}">אני מפקד</button>
          <button type="button" data-c-choice="person" class="pill-btn ${extState.cmdChoice === 'person' ? 'active' : ''}">בחירת מפקד</button>
        </div>
        ${extState.cmdChoice === 'person' ? `
          <div class="ac-wrap">
            <div id="ext-cmd-row" class="ac-input-wrap">
              <input id="ext-cmd-search" class="input" type="text" autocomplete="off" value="${escapeHtml(formatPersonDisplay(extState.cmdPersonId, extState.cmdCustomId))}" placeholder="חפש לפי שם פרטי / משפחה / ת&quot;ז..." />
            </div>
            <div id="ext-cmd-list" class="ac-list"></div>
          </div>
          <div id="ext-cmd-name-wrap" style="display:${personNeedsManualName(extState.cmdPersonId, extState.cmdCustomId) ? 'block' : 'none'};">
            <input id="ext-cmd-name" class="input" type="text" autocomplete="off" value="${escapeHtml(extState.cmdCustomName || '')}" placeholder="שם מלא (רק אם SmartBase לא מכיר את הת&quot;ז)" />
          </div>
        ` : ''}
      </div>

      <div class="card">
        <label class="lbl" style="margin:0;">מפקד משלח</label>
        <div class="grid-2">
          <button type="button" data-disp-choice="me" class="pill-btn ${extState.dispChoice === 'me' ? 'active' : ''}">אני משלח</button>
          <button type="button" data-disp-choice="person" class="pill-btn ${extState.dispChoice === 'person' ? 'active' : ''}">בחירת משלח</button>
        </div>
        ${extState.dispChoice === 'person' ? `
          <div class="ac-wrap">
            <div id="ext-disp-row" class="ac-input-wrap">
              <input id="ext-disp-search" class="input" type="text" autocomplete="off" value="${escapeHtml(formatPersonDisplay(extState.dispPersonId, extState.dispCustomId))}" placeholder="חפש שם משלח (למשל: שי) או ת&quot;ז..." />
            </div>
            <div id="ext-disp-list" class="ac-list"></div>
          </div>
          <div id="ext-disp-name-wrap" style="display:${personNeedsManualName(extState.dispPersonId, extState.dispCustomId) ? 'block' : 'none'};">
            <input id="ext-disp-name" class="input" type="text" autocomplete="off" value="${escapeHtml(extState.dispCustomName || '')}" placeholder="שם מלא (רק אם SmartBase לא מכיר את הת&quot;ז)" />
          </div>
        ` : ''}
      </div>

      <div class="row" style="gap:8px;">
        <button id="ext-back-step1" type="button" class="sm-btn" style="min-height:52px;padding:0 16px;">→ חזור</button>
        <button id="ext-next-step2" type="button" class="run-btn" style="flex:1;">המשך לשלב 3: ק"מ וחתימה ←</button>
      </div>
    `;

    const vehNickWrap = shadow.getElementById('ext-veh-nick-wrap');
    const vehNickInput = shadow.getElementById('ext-veh-nickname');
    const vehSearchInput = shadow.getElementById('ext-veh-search');

    const syncVehNickVisibility = (plate) => {
      if (!vehNickWrap) return;
      const cleanPlate = String(plate || '').replace(/\D/g, '');
      if (cleanPlate.length < 4) {
        vehNickWrap.style.display = 'none';
        return;
      }
      const existing = (appData.vehicles || []).find(v => String(v.plate || '').trim() === cleanPlate);
      const needsNick = !existing || (extState.pendingNicknamePlate === cleanPlate && (!existing.name || existing.name === 'רכב'));
      vehNickWrap.style.display = needsNick ? 'block' : 'none';
    };

    if (vehNickInput) {
      vehNickInput.addEventListener('input', () => {
        const nick = vehNickInput.value.trim();
        extState.newVehicleNickname = nick;
        const plate = String(extState.selectedVehiclePlate || '').trim();
        if (plate.length >= 4 && extState.pendingNicknamePlate === plate) {
          const saved = (appData.vehicles || []).find(v => String(v.plate || '').trim() === plate);
          if (saved) {
            saved.name = nick || 'רכב';
            if (Array.isArray(appData.recentVehicles)) {
              for (const rv of appData.recentVehicles) {
                if (rv && String(rv.plate || '').trim() === plate) rv.name = saved.name;
              }
            }
            saveData();
            if (vehSearchInput) {
              vehSearchInput.value = nick ? `${nick} (${plate})` : plate;
            }
          }
        }
      });
    }

    shadow.querySelectorAll('[data-q-veh-chip]').forEach(btn => {
      btn.addEventListener('click', () => {
        extState.selectedVehiclePlate = btn.getAttribute('data-q-veh-chip');
        extState.newVehicleNickname = '';
        extState.pendingNicknamePlate = '';
        recordVehicleUsage(extState.selectedVehiclePlate);
        render();
      });
    });

    wireAutocomplete({
      inputEl: vehSearchInput,
      listEl: shadow.getElementById('ext-veh-list'),
      rowEl: shadow.getElementById('ext-veh-row'),
      clearOnTap: true,
      sticky: true,
      typedOk: v => parseVehicleInput(v).plate.length >= 4,
      getItems: buildVehicleItems,
      getCommittedSnapshot: () => ({
        plate: extState.selectedVehiclePlate || '',
        nick: extState.newVehicleNickname || '',
        pendingPlate: extState.pendingNicknamePlate || ''
      }),
      isCommitted: () => Boolean(extState.selectedVehiclePlate && String(extState.selectedVehiclePlate).replace(/\D/g, '').length >= 4),
      onRestore: snap => {
        if (!snap) return;
        extState.selectedVehiclePlate = snap.plate || '';
        extState.newVehicleNickname = snap.nick || '';
        extState.pendingNicknamePlate = snap.pendingPlate || '';
        if (vehNickInput) vehNickInput.value = snap.nick || '';
        syncVehNickVisibility(snap.plate || '');
      },
      onInputRaw: raw => {
        const parsed = parseVehicleInput(raw);
        if (parsed.plate.length >= 4) {
          extState.selectedVehiclePlate = parsed.plate;
          if (parsed.nickname) {
            extState.newVehicleNickname = parsed.nickname;
            if (vehNickInput && vehNickInput.value !== parsed.nickname) {
              vehNickInput.value = parsed.nickname;
            }
          }
          syncVehNickVisibility(parsed.plate);
        } else if (!String(raw || '').trim()) {
          extState.selectedVehiclePlate = '';
          extState.newVehicleNickname = '';
          extState.pendingNicknamePlate = '';
          if (vehNickInput) vehNickInput.value = '';
          syncVehNickVisibility('');
        } else {
          extState.selectedVehiclePlate = '';
          syncVehNickVisibility('');
        }
      },
      onSelect: item => {
        if (!item) {
          extState.selectedVehiclePlate = '';
          extState.newVehicleNickname = '';
          extState.pendingNicknamePlate = '';
          if (vehNickInput) vehNickInput.value = '';
          syncVehNickVisibility('');
          return;
        }
        const plateDigits = String(item.value || '').replace(/\D/g, '');
        if (plateDigits.length >= 9) return;
        const effectiveNick = String(item.nickname || (item.isNewVehicle ? extState.newVehicleNickname : '') || '').trim();
        const added = ensureVehicleSaved(item.value, effectiveNick);
        extState.selectedVehiclePlate = item.value;
        recordVehicleUsage(item.value, effectiveNick);
        if ((added || item.isNewVehicle) && !effectiveNick) {
          extState.pendingNicknamePlate = item.value;
          extState.newVehicleNickname = '';
        } else {
          extState.pendingNicknamePlate = '';
          extState.newVehicleNickname = '';
        }
        if (added || item.isNewVehicle) {
          const toastLabel = maskIdRunsInText(effectiveNick ? `${effectiveNick} (${item.value})` : item.value);
          showToast(`רכב ${toastLabel} נשמר ב"רכבים שמורים" ✓`);
        }
        render();
      }
    });

    shadow.querySelectorAll('[data-d-choice]').forEach(b => b.addEventListener('click', () => {
      extState.driverChoice = b.getAttribute('data-d-choice');
      if (extState.driverChoice === 'me') clearPendingNameLookupForRole('driver');
      render();
    }));
    shadow.querySelectorAll('[data-c-choice]').forEach(b => b.addEventListener('click', () => {
      extState.cmdChoice = b.getAttribute('data-c-choice');
      if (extState.cmdChoice === 'me') clearPendingNameLookupForRole('cmd');
      render();
    }));
    shadow.querySelectorAll('[data-disp-choice]').forEach(b => b.addEventListener('click', () => {
      extState.dispChoice = b.getAttribute('data-disp-choice');
      if (extState.dispChoice === 'me') clearPendingNameLookupForRole('disp');
      render();
    }));

    const wireRolePerson = (inputId, listId, rowId, idKey, customKey, roleKey, roleLabel) => {
      const inp = shadow.getElementById(inputId);
      if (!inp) return;
      const nameKey = { driver: 'driverCustomName', cmd: 'cmdCustomName', disp: 'dispCustomName' }[roleKey];
      const nameInp = shadow.getElementById(inputId.replace('-search', '-name'));
      const nameWrap = shadow.getElementById(inputId.replace('-search', '-name-wrap'));
      const refreshNameField = () => {
        if (!nameWrap) return;
        nameWrap.style.display = personNeedsManualName(extState[idKey], extState[customKey]) ? 'block' : 'none';
      };
      if (nameInp && nameKey) {
        nameInp.addEventListener('input', () => { extState[nameKey] = nameInp.value; });
      }
      const activeRoleId = () => String(extState[idKey] === NEW_ID_VAL ? extState[customKey] : extState[idKey] || '').replace(/\D/g, '');
      let prevRoleId = activeRoleId();
      const syncNameToId = () => {
        const cur = activeRoleId();
        if (cur !== prevRoleId) {
          prevRoleId = cur;
          if (nameKey) extState[nameKey] = '';
          if (nameInp) nameInp.value = '';
        }
        refreshNameField();
      };
      const listElForName = shadow.getElementById(listId);
      ['input', 'blur', 'focus'].forEach(ev => inp.addEventListener(ev, () => setTimeout(syncNameToId, 0)));
      if (listElForName) ['pointerdown', 'click'].forEach(ev => listElForName.addEventListener(ev, () => setTimeout(syncNameToId, 60)));
      wireAutocomplete({
        inputEl: inp,
        listEl: shadow.getElementById(listId),
        rowEl: shadow.getElementById(rowId),
        clearOnTap: true,
        sticky: true,
        getItems: raw => buildPeopleItems(raw, roleLabel),
        getCommittedSnapshot: () => ({
          id: extState[idKey] || '',
          custom: extState[customKey] || ''
        }),
        isCommitted: () => {
          const activeId = extState[idKey] === NEW_ID_VAL ? extState[customKey] : extState[idKey];
          return String(activeId || '').replace(/\D/g, '').length === 9;
        },
        onRestore: snap => {
          if (!snap) return;
          extState[idKey] = snap.id || '';
          extState[customKey] = snap.custom || '';
          const restoredId = snap.id === NEW_ID_VAL ? snap.custom : snap.id;
          if (restoredId && String(restoredId).replace(/\D/g, '').length === 9) {
            const existing = (appData.people || []).find(p => p && p.id === restoredId);
            if (!existing || isPlaceholderPersonName(existing)) {
              registerPersonIdForAutoName(restoredId, roleKey, roleLabel);
            } else {
              clearPendingNameLookupForRole(roleKey);
            }
          }
        },
        onInputRaw: raw => {
          const digits = String(raw || '').replace(/\D/g, '').slice(0, 9);
          if (digits.length === 9) {
            const existing = (appData.people || []).find(p => p && p.id === digits);
            if (existing) {
              extState[idKey] = existing.id;
              extState[customKey] = '';
              if (isPlaceholderPersonName(existing)) {
                registerPersonIdForAutoName(existing.id, roleKey, roleLabel);
              } else {
                clearPendingNameLookupForRole(roleKey);
              }
            } else {
              extState[idKey] = NEW_ID_VAL;
              extState[customKey] = digits;
              registerPersonIdForAutoName(digits, roleKey, roleLabel);
            }
          } else {
            extState[idKey] = '';
            extState[customKey] = '';
            clearPendingNameLookupForRole(roleKey);
          }
        },
        onSelect: item => {
          if (!item) {
            extState[idKey] = '';
            extState[customKey] = '';
            clearPendingNameLookupForRole(roleKey);
            return;
          }
          if (item.value === NEW_ID_VAL) {
            extState[idKey] = NEW_ID_VAL;
            extState[customKey] = item.customId || '';
            if (item.customId) registerPersonIdForAutoName(item.customId, roleKey, roleLabel);
          } else {
            extState[idKey] = item.value;
            extState[customKey] = '';
            recordPersonUsage(item.value);
            const existing = (appData.people || []).find(p => p && p.id === item.value);
            if (existing && isPlaceholderPersonName(existing)) {
              registerPersonIdForAutoName(item.value, roleKey, roleLabel);
            } else {
              clearPendingNameLookupForRole(roleKey);
            }
          }
        }
      });
    };

    wireRolePerson('ext-drv-search', 'ext-drv-list', 'ext-drv-row', 'driverPersonId', 'driverCustomId', 'driver', 'נהג');
    wireRolePerson('ext-cmd-search', 'ext-cmd-list', 'ext-cmd-row', 'cmdPersonId', 'cmdCustomId', 'cmd', 'מפקד משימה');
    wireRolePerson('ext-disp-search', 'ext-disp-list', 'ext-disp-row', 'dispPersonId', 'dispCustomId', 'disp', 'מפקד משלח');

    shadow.getElementById('ext-back-step1').addEventListener('click', () => { if (acClickSwallowed()) return; extState.step = 1; render(); });
    shadow.getElementById('ext-next-step2').addEventListener('click', () => {
      if (acClickSwallowed()) return;
      if (extState.selectedVehiclePlate && extState.selectedVehiclePlate.replace(/\D/g, '').length >= 4) {
        recordVehicleUsage(extState.selectedVehiclePlate, extState.newVehicleNickname);
      }
      extState.newVehicleNickname = '';
      extState.pendingNicknamePlate = '';
      const registerIfPending = (choice, pid, cid, roleKey, roleLabel) => {
        if (choice !== 'person') {
          clearPendingNameLookupForRole(roleKey);
          return;
        }
        const id = String(pid === NEW_ID_VAL ? cid : pid || '').replace(/\D/g, '').slice(0, 9);
        if (id.length !== 9) return;
        const existing = (appData.people || []).find(p => p && p.id === id);
        if (!existing || isPlaceholderPersonName(existing)) {
          registerPersonIdForAutoName(id, roleKey, roleLabel);
        }
      };
      registerIfPending(extState.driverChoice, extState.driverPersonId, extState.driverCustomId, 'driver', 'נהג');
      registerIfPending(extState.cmdChoice, extState.cmdPersonId, extState.cmdCustomId, 'cmd', 'מפקד משימה');
      registerIfPending(extState.dispChoice, extState.dispPersonId, extState.dispCustomId, 'disp', 'מפקד משלח');
      extState.step = 3;
      render();
    });
  }

  function renderStep3() {
    const plate = extState.selectedVehiclePlate;
    const lastOdo = plate && appData.lastOdometers ? appData.lastOdometers[plate] : '';
    const routePreview = `${extState.quickOrigin || '—'}${extState.quickStop ? ` ◄ ${extState.quickStop}` : ''} ◄ ${extState.quickDest || '—'}`;
    const resolveLabel = (choice, pid, cid) => {
      if (choice === 'me') return 'אני';
      const id = pid === '__NEW__' ? cid : pid;
      if (!id) return 'לא נבחר';
      const found = (appData.people || []).find(p => p.id === id);
      return (found && !isPlaceholderPersonName(found)) ? `${found.name} (${id})` : id;
    };
    const driverTxt = resolveLabel(extState.driverChoice, extState.driverPersonId, extState.driverCustomId);
    const cmdTxt = resolveLabel(extState.cmdChoice, extState.cmdPersonId, extState.cmdCustomId);
    const dispTxt = resolveLabel(extState.dispChoice, extState.dispPersonId, extState.dispCustomId);

    bodyEl.innerHTML = `
      <div class="card accent" style="font-size:12px;gap:5px;">
        <div style="font-weight:900;font-size:13px;">📋 סיכום לפני מילוי אוטומטי מלא:</div>
        <div><strong>מסלול:</strong> ${escapeHtml(routePreview)}</div>
        <div><strong>מטרה וסוג:</strong> ${escapeHtml(extState.quickPurpose)} • ${escapeHtml(extState.quickTripType)}</div>
        <div><strong>רכב וצוות:</strong> ${escapeHtml(plate || 'לא נבחר')} • נהג: ${escapeHtml(driverTxt)} • מפקד: ${escapeHtml(cmdTxt)} • משלח: ${escapeHtml(dispTxt)}</div>
      </div>

      <div class="card">
        <div class="row">
          <label class="lbl" style="margin:0;">קילומטראז' נוכחי ברכב</label>
          ${lastOdo ? `<span style="font-size:12px;font-weight:800;color:var(--emerald-border);">אחרון: ${escapeHtml(lastOdo)} ק"מ</span>` : ''}
        </div>
        <input id="ext-q-odo" class="input odo-big" type="text" inputmode="numeric" value="${escapeHtml(extState.quickOdometer)}" placeholder="${lastOdo ? escapeHtml(lastOdo) : '84250'}" />
      </div>

      <div class="card">
        <div class="row">
          <span class="lbl" style="margin:0;">✍️ הסכמה + חתימה אוטומטית</span>
          <span style="font-size:12px;font-weight:800;color:${(appData.signature || []).length ? 'var(--emerald-border)' : 'var(--danger)'};">
            ${(appData.signature || []).length ? 'חתימה שמורה ✓' : 'אין חתימה שמורה'}
          </span>
        </div>
        ${(appData.signature || []).length ? '' : `<button id="ext-go-sign" type="button" class="sm-btn primary" style="width:100%;">✍️ שמור את החתימה שלי (פעם אחת)</button>`}
        <label class="row" style="justify-content:flex-start;gap:8px;font-size:13px;font-weight:700;cursor:pointer;">
          <input id="ext-auto-save" type="checkbox" ${appData.autoSaveSign ? 'checked' : ''} style="width:20px;height:20px;" />
          ללחוץ "שמירה והתחלת נסיעה" אוטומטית בסוף
        </label>
        <label class="row" style="justify-content:flex-start;gap:8px;font-size:13px;font-weight:700;cursor:pointer;">
          <input id="ext-auto-open-ticket" type="checkbox" ${appData.autoOpenTicketAfterSave !== false ? 'checked' : ''} style="width:20px;height:20px;" />
          לפתוח כרטיס "בהמתנה" ולעקוב אחרי חתימות אוטומטית
        </label>
      </div>

      <div class="row" style="gap:8px;">
        <button id="ext-back-step2" type="button" class="sm-btn" style="min-height:52px;padding:0 16px;">→ חזור</button>
        <button id="ext-run-all" type="button" class="run-btn" style="flex:1;">
          ⚡ מלא כרטיס עבודה מלא (שלב 1 ← 3)
        </button>
      </div>
    `;

    shadow.getElementById('ext-q-odo').addEventListener('input', e => {
      const clean = e.target.value.replace(/\D/g, '');
      e.target.value = clean;
      extState.quickOdometer = clean;
    });

    shadow.getElementById('ext-auto-save').addEventListener('change', e => {
      appData.autoSaveSign = e.target.checked;
      saveData();
    });
    shadow.getElementById('ext-auto-open-ticket').addEventListener('change', e => {
      appData.autoOpenTicketAfterSave = e.target.checked;
      saveData();
    });
    const goSign = shadow.getElementById('ext-go-sign');
    if (goSign) goSign.addEventListener('click', () => { extState.tab = 'manage'; render(); });

    shadow.getElementById('ext-back-step2').addEventListener('click', () => { if (acClickSwallowed()) return; extState.step = 2; render(); });
    shadow.getElementById('ext-run-all').addEventListener('click', runFullAutopilot);
  }

  function getAndroidPermissionsStatus() {
    try {
      if (window.AndroidTrip && typeof window.AndroidTrip.getPermissionsStatus === 'function') {
        return JSON.parse(window.AndroidTrip.getPermissionsStatus());
      }
    } catch (_) {}
    return { location: true, notifications: true };
  }

  function updateTripTabLiveStats() {
    const trip = getLiveTripState();
    const nativeWatch = getNativeSignWatchState();
    const watch = nativeWatch.active ? nativeWatch : getSignWatchState();
    const timeEl = shadow.getElementById('trip-stat-time');
    const kmEl = shadow.getElementById('trip-stat-km');
    const odoEl = shadow.getElementById('trip-stat-odo');
    const idleEl = shadow.getElementById('trip-stat-idle');
    const watchEl = shadow.getElementById('trip-watch-status');
    if (timeEl) timeEl.textContent = trip.active ? formatDurationMMSS(trip.elapsedSec) : '00:00';
    if (kmEl) kmEl.textContent = `+${Number(trip.gpsKm || 0).toFixed(1)} ק"מ`;
    if (odoEl) odoEl.textContent = trip.estimatedOdo > 0 ? String(trip.estimatedOdo) : '—';
    if (idleEl) idleEl.textContent = trip.active ? `${trip.idleMinutes || 0} דק' ללא תנועה` : 'לא פעיל';
    if (watchEl) {
      if (nativeWatch.active) {
        const cntTxt = nativeWatch.totalCount > 0 ? ` (${nativeWatch.signedCount}/${nativeWatch.totalCount} חתמו)` : '';
        watchEl.textContent = `⏳ בודק ברקע כל 15 שנ'${cntTxt} • פעיל גם במסך נעול`;
      } else {
        watchEl.textContent = watch.active
          ? `⏳ פעיל — מרענן את הדף בעוד ${signWatchCountdown} שניות`
          : (findYesArrivedButton({ strict: false }) ? '✅ זוהה "כן, הגעתי" — כולם חתמו!' : 'כבוי');
      }
    }
  }

  function renderTripTab() {
    const meta = extractOpenTicketMeta();
    const listState = detectRequestsListTicketState();
    const trip = getLiveTripState();
    const nativeWatch = getNativeSignWatchState();
    const watch = nativeWatch.active ? nativeWatch : getSignWatchState();
    const isRealSmartBaseAndroid = /smartbase\.digital\.idf\.il/i.test(location.hostname) && Boolean(window.AndroidTrip && typeof window.AndroidTrip.startSignWatch === 'function');
    const perms = getAndroidPermissionsStatus();
    const needsPerms = Boolean(window.AndroidTrip) && (!perms.location || !perms.notifications);

    const plate = trip.plate || meta.plate || extState.selectedVehiclePlate || '';
    const lastOdo = plate && appData.lastOdometers ? Number(appData.lastOdometers[plate] || 0) : 0;
    const startOdo = Number(trip.startOdo || meta.startOdo || (extState.quickOdometer || '').replace(/\D/g, '') || lastOdo || 0);
    const route = trip.route || meta.route || listState.route || (extState.quickOrigin && extState.quickDest ? `${extState.quickOrigin} ◄ ${extState.quickDest}` : 'כרטיס עבודה');
    const watchInitialTxt = nativeWatch.active
      ? `⏳ בודק ברקע כל 15 שנ'${nativeWatch.totalCount > 0 ? ` (${nativeWatch.signedCount}/${nativeWatch.totalCount} חתמו)` : ''} • פעיל גם במסך נעול`
      : (watch.active ? `⏳ פעיל — מרענן את הדף בעוד ${signWatchCountdown} שניות` : (findYesArrivedButton({ strict: false }) ? '✅ זוהה "כן, הגעתי" — כולם חתמו!' : 'כבוי'));

    bodyEl.innerHTML = `
      ${needsPerms ? `
        <div class="card" style="border-color:#f59e0b;background:rgba(245,158,11,0.12);">
          <span class="lbl" style="margin:0;color:#fbbf24;">⚠️ חסרות הרשאות להתראות ול-GPS באנדרואיד</span>
          <span class="sub-lbl" style="margin:0;">
            ${!perms.notifications ? '• הרשאת התראות (חובה להתראה קבועה ולהתראת "כולם חתמו")<br/>' : ''}
            ${!perms.location ? '• הרשאת מיקום (חובה למדידת ק"מ בזמן אמת ותזכורת 30 דק\')' : ''}
          </span>
          <button id="trip-btn-perms" type="button" class="sm-btn primary" style="width:100%;">📍🔔 אשר הרשאות מיקום והתראות עכשיו</button>
        </div>
      ` : ''}

      <div class="card accent">
        <div class="row">
          <span class="lbl" style="margin:0;">🚗 מעקב נסיעה ו-GPS בזמן אמת</span>
          <span style="font-size:11px;font-weight:800;color:${trip.active ? 'var(--emerald-border)' : 'var(--text-muted)'};">
            ${trip.active ? 'פעיל ●' : 'ממתין להתחלה'}
          </span>
        </div>
        <div style="font-size:12px;color:var(--text-muted);">
          <strong>מסלול:</strong> ${escapeHtml(route)}${plate ? ` • <strong>רכב:</strong> ${escapeHtml(plate)}` : ''}
        </div>
        <div class="grid-2">
          <div class="list-row" style="flex-direction:column;align-items:flex-start;gap:2px;">
            <span class="sub-lbl" style="margin:0;">⏱️ זמן נסיעה</span>
            <strong id="trip-stat-time" style="font-size:18px;font-family:monospace;">${trip.active ? formatDurationMMSS(trip.elapsedSec) : '00:00'}</strong>
          </div>
          <div class="list-row" style="flex-direction:column;align-items:flex-start;gap:2px;">
            <span class="sub-lbl" style="margin:0;">🛣️ מרחק GPS</span>
            <strong id="trip-stat-km" style="font-size:18px;font-family:monospace;">+${Number(trip.gpsKm || 0).toFixed(1)} ק"מ</strong>
          </div>
          <div class="list-row" style="flex-direction:column;align-items:flex-start;gap:2px;">
            <span class="sub-lbl" style="margin:0;">🔢 ק"מ התחלתי</span>
            <strong style="font-size:15px;">${startOdo || '—'}</strong>
          </div>
          <div class="list-row" style="flex-direction:column;align-items:flex-start;gap:2px;">
            <span class="sub-lbl" style="margin:0;">🎯 מד משוער</span>
            <strong id="trip-stat-odo" style="font-size:15px;color:var(--emerald-border);">${trip.estimatedOdo > 0 ? trip.estimatedOdo : (startOdo || '—')}</strong>
          </div>
        </div>
        <div style="font-size:11px;color:var(--text-muted);">
          מצב עצירה: <strong id="trip-stat-idle">${trip.active ? `${trip.idleMinutes || 0} דק' ללא תנועה` : 'לא פעיל'}</strong> (תזכורת סגירה אחרי 30 דק')
        </div>

        ${trip.active ? `
          <button id="trip-btn-quick-close" type="button" class="run-btn" style="background:linear-gradient(135deg,#059669 0%,#10b981 100%);">
            🏁 סגירה מהירה של הכרטיס
          </button>
          <button id="trip-btn-stop" type="button" class="sm-btn" style="width:100%;">⏹️ הפסק מעקב נסיעה</button>
        ` : `
          <button id="trip-btn-start" type="button" class="run-btn">
            ▶️ התחל מעקב GPS + התראה קבועה
          </button>
          <button id="trip-btn-quick-close" type="button" class="sm-btn emerald" style="width:100%;">
            🏁 סגירה מהירה של הכרטיס
          </button>
        `}
      </div>

      <div class="card">
        <div class="row">
          <span class="lbl" style="margin:0;">⏳ התראת "כולם חתמו" (גם במסך נעול)</span>
        </div>
        <div id="trip-watch-status" style="font-size:12px;font-weight:700;color:${watch.active ? '#fbbf24' : 'var(--text-muted)'};">
          ${watchInitialTxt}
        </div>
        ${watch.active ? `
          <button id="trip-btn-watch-stop" type="button" class="sm-btn" style="width:100%;">⏸️ עצור מעקב חתימות</button>
        ` : `
          <button id="trip-btn-watch-start" type="button" class="sm-btn primary" style="width:100%;">${isRealSmartBaseAndroid ? '⏳ הפעל התראת "כולם חתמו" (גם במסך נעול)' : '⏳ הפעל מעקב חתימות (רענון כל 10 שנ\')'}</button>
        `}
      </div>
    `;

    const permBtn = shadow.getElementById('trip-btn-perms');
    if (permBtn) {
      permBtn.addEventListener('click', () => {
        window.AndroidTrip && window.AndroidTrip.requestTripPermissions();
        setTimeout(() => { if (extState.open && extState.tab === 'trip') renderTripTab(); }, 1500);
      });
    }

    const startBtn = shadow.getElementById('trip-btn-start');
    if (startBtn) {
      startBtn.addEventListener('click', () => {
        startLiveTripTracking({ route, plate, startOdo, ticketUrl: location.href, ticketId: meta.ticketId || listState.ticketId || '' });
        closeDrawer();
        showToast('🚗 מעקב GPS + התראה קבועה הופעלו!');
      });
    }

    const stopBtn = shadow.getElementById('trip-btn-stop');
    if (stopBtn) {
      stopBtn.addEventListener('click', () => {
        stopLiveTripTracking();
        render();
        showToast('מעקב הנסיעה הופסק');
      });
    }

    const qcBtn = shadow.getElementById('trip-btn-quick-close');
    if (qcBtn) {
      qcBtn.addEventListener('click', () => {
        closeDrawer();
        openQuickCloseModal();
      });
    }

    const wStartBtn = shadow.getElementById('trip-btn-watch-start');
    if (wStartBtn) {
      wStartBtn.addEventListener('click', () => {
        startPendingSignWatcher();
        closeDrawer();
      });
    }

    const wStopBtn = shadow.getElementById('trip-btn-watch-stop');
    if (wStopBtn) {
      wStopBtn.addEventListener('click', () => {
        stopPendingSignWatcher();
        render();
      });
    }
  }

  function renderManage() {
    bodyEl.innerHTML = `
      <div class="card">
        <label class="lbl" style="margin:0;">תעודת הזהות הקבועה שלי</label>
        <div class="row">
          <input id="mgmt-my-id" class="input" type="text" inputmode="numeric" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" maxlength="9" value="${escapeHtml(appData.myId)}" placeholder="9 ספרות" />
          <button id="mgmt-save-my-id" type="button" class="sm-btn primary">שמור</button>
        </div>
      </div>

      <div class="card">
        <div class="row">
          <label class="lbl" style="margin:0;">✍️ החתימה שלי (לחתימה אוטומטית)</label>
          <span id="sig-status" style="font-size:12px;font-weight:800;color:${(appData.signature || []).length ? 'var(--emerald-border)' : 'var(--text-muted)'};">
            ${(appData.signature || []).length ? 'שמורה ✓' : 'לא שמורה'}
          </span>
        </div>
        <span class="sub-lbl">חתום כאן באצבע פעם אחת — החתימה תועתק לחלון "חתימה דיגיטלית". נשמרת רק במכשיר.</span>
        <canvas id="sig-pad" style="width:100%;height:150px;background:#ffffff;border-radius:12px;border:1.5px dashed var(--border);touch-action:none;display:block;"></canvas>
        <div class="grid-2">
          <button id="sig-clear" type="button" class="sm-btn" style="width:100%;">מחיקה</button>
          <button id="sig-save" type="button" class="sm-btn emerald" style="width:100%;">שמור חתימה</button>
        </div>
      </div>

      <div class="card">
        <span class="lbl" style="margin:0;">מסלולים קבועים</span>
        <input id="new-route-name" class="input" type="text" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" placeholder="שם מסלול (אופציונלי — נוצר אוטומטית)" />
        <div class="grid-3">
          <input id="new-route-origin" class="input" type="text" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" placeholder="מוצא" />
          <input id="new-route-stop" class="input" type="text" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" placeholder="עצירה" />
          <input id="new-route-dest" class="input" type="text" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" placeholder="יעד" />
        </div>
        <button id="btn-add-route" type="button" class="dark-btn">+ הוסף מסלול</button>
        ${appData.routes.map((r, idx) => `
          <div class="list-row">
            <span class="truncate">${escapeHtml(r.name)}</span>
            <button type="button" class="del-btn" data-del-route="${idx}">מחק</button>
          </div>
        `).join('')}
      </div>

      <div class="card">
        <span class="lbl" style="margin:0;">רכבים שמורים</span>
        <div class="grid-2">
          <input id="new-veh-name" class="input" type="text" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" placeholder="כינוי (היילקס)" />
          <input id="new-veh-plate" class="input" type="text" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" placeholder="מס' צ' / רישוי" />
        </div>
        <button id="btn-add-veh" type="button" class="dark-btn">+ הוסף רכב</button>
        ${appData.vehicles.map((v, idx) => `
          <div class="list-row">
            <span class="truncate">${escapeHtml(v.name)} — ${escapeHtml(v.plate)}</span>
            <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
              <button type="button" class="sm-btn" style="min-height:28px;padding:3px 8px;" data-edit-veh="${idx}">✏️ שם</button>
              <button type="button" class="del-btn" data-del-veh="${idx}">מחק</button>
            </div>
          </div>
        `).join('')}
      </div>

      <div class="card">
        <span class="lbl" style="margin:0;">אנשי צוות / משלחים (ללא טלפון)</span>
        <div class="grid-2">
          <input id="new-person-name" class="input" type="text" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" placeholder="שם (דני משלח)" />
          <input id="new-person-id" class="input" type="text" inputmode="numeric" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" maxlength="9" placeholder="תעודת זהות" />
        </div>
        <button id="btn-add-person" type="button" class="dark-btn">+ הוסף אדם</button>
        ${appData.people.map((p, idx) => {
          const roleBadge = p.role && !String(p.name || '').includes(`(${p.role})`) ? ` (${p.role})` : '';
          return `
          <div class="list-row">
            <span style="display:flex;flex-direction:column;gap:2px;min-width:0;flex:1;"><span class="truncate">${escapeHtml(p.name)}${escapeHtml(roleBadge)}</span><span style="font-size:12px;opacity:.8;direction:ltr;text-align:right;">${escapeHtml(p.id)}</span></span>
            ${isPlaceholderPersonName(p) ? `<button type="button" class="del-btn" style="color:#34d399;" data-name-person="${idx}">הוסף שם</button>` : ''}
            <button type="button" class="del-btn" data-del-person="${idx}">מחק</button>
          </div>
        `;
        }).join('')}
      </div>

      <div class="card accent">
        <span class="lbl" style="margin:0;">📤 שיתוף רשימות יחידה (ללא ת"ז אישית)</span>
        <div class="grid-2">
          <button id="btn-export-cfg" type="button" class="sm-btn primary" style="width:100%;">📋 העתק קוד</button>
          <button id="btn-import-cfg" type="button" class="sm-btn" style="width:100%;">📥 ייבא קוד</button>
        </div>
      </div>

      <div class="card" style="border-color:#f59e0b;">
        <div class="row">
          <span class="lbl" style="margin:0;">🧪 בדיקות בטוחות (ללא הודעה לקצין הרכב)</span>
          <span style="font-size:11px;font-weight:800;color:${isSandboxMode() ? '#fbbf24' : 'var(--text-muted)'};">${isSandboxMode() ? 'פעיל' : 'כבוי'}</span>
        </div>
        <span class="sub-lbl" style="margin:0;">חוסם שליחת כרטיסים לשרתי SmartBase בזיכרון המכשיר. מתאפס אוטומטית בכל הפעלה מחדש.</span>
        <label class="row" style="justify-content:flex-start;gap:8px;font-size:13px;font-weight:800;cursor:pointer;">
          <input id="chk-sandbox-mode" type="checkbox" ${isSandboxMode() ? 'checked' : ''} style="width:20px;height:20px;" />
          🛡️ מצב בדיקה בטוח (חסימת שליחת כרטיס לשרת)
        </label>
        ${window.AndroidTrip ? `
          ${location.href.toLowerCase().includes('simulator.html') ? `
            <button id="btn-open-real-sb" type="button" class="sm-btn primary" style="width:100%;">🌐 חזור ל-SmartBase האמיתי</button>
          ` : `
            <button id="btn-open-sim" type="button" class="sm-btn emerald" style="width:100%;">🧪 פתח סימולטור אופליין (מנותק משרת צה"ל)</button>
          `}
          <button id="btn-req-trip-perms" type="button" class="sm-btn" style="width:100%;">📍 אשר הרשאות מיקום והתראות (למעקב GPS)</button>
        ` : ''}
        <button id="btn-copy-ticket-diag" type="button" class="sm-btn" style="width:100%;">📡 העתק מבנה API וכרטיס (קריאה בלבד, ללא פרטים אישיים)</button>
      </div>

      <button id="btn-copy-dom-diag" type="button" class="sm-btn" style="width:100%;">
        🩺 העתק דוח אבחון שדות (לתמיכה)
      </button>

      <button id="btn-copy-qc-log" type="button" class="sm-btn" style="width:100%;">
        📋 העתק לוג סגירה מהירה
      </button>

      <button id="btn-copy-people-log" type="button" class="sm-btn" style="width:100%;">
        📋 העתק לוג שמירת צוות
      </button>

      <button id="btn-copy-session-report" type="button" class="sm-btn" style="width:100%;">
        העתק דוח הפעלה
      </button>

      <button id="btn-toggle-adv" type="button" class="sm-btn" style="width:100%;">
        🔧 ${extState.showAdvanced ? 'הסתר כיול שדות מתקדם' : 'כיול שדות מתקדם (אם שדה לא מתמלא)'}
      </button>

      ${extState.showAdvanced ? `
        <div class="card">
          <span class="sub-lbl">לחץ "כייל" ואז גע בשדה האמיתי בדף SmartBase:</span>
          ${FIELD_DEFS.map(def => {
            const saved = appData.customSelectors[def.key];
            return `
              <div class="list-row">
                <span class="truncate">${saved ? '🟢 ' : ''}${escapeHtml(def.label)}</span>
                <div style="display:flex;gap:4px;">
                  <button type="button" class="sm-btn" data-cal="${def.key}">כייל</button>
                  ${saved ? `<button type="button" class="del-btn" data-cal-clear="${def.key}">איפוס</button>` : ''}
                </div>
              </div>
            `;
          }).join('')}
        </div>
      ` : ''}
    `;

    shadow.getElementById('mgmt-save-my-id').addEventListener('click', () => {
      const val = shadow.getElementById('mgmt-my-id').value.replace(/\D/g, '').slice(0, 9);
      if (val.length !== 9) { showToast('יש להזין 9 ספרות'); return; }
      appData.myId = val;
      extState.editingMyId = false;
      saveData();
      showToast('תעודת הזהות הקבועה נשמרה ✓');
    });

    const sigPad = wireSignaturePad(shadow.getElementById('sig-pad'));
    shadow.getElementById('sig-clear').addEventListener('click', () => sigPad.clear());
    shadow.getElementById('sig-save').addEventListener('click', () => {
      const strokes = sigPad.get();
      const totalPts = strokes.reduce((n, s) => n + s.length, 0);
      if (totalPts < 8) { showToast('חתום חתימה מלאה לפני השמירה'); return; }
      appData.signature = strokes;
      saveData();
      showToast('החתימה נשמרה ✓');
      render();
    });

    shadow.getElementById('btn-add-route').addEventListener('click', () => {
      const origin = shadow.getElementById('new-route-origin').value.trim();
      const stop = shadow.getElementById('new-route-stop').value.trim();
      const dest = shadow.getElementById('new-route-dest').value.trim();
      const rawName = shadow.getElementById('new-route-name').value.trim();
      if (!origin || !dest) { showToast('יש למלא לפחות מוצא ויעד'); return; }
      const name = rawName || `${origin}${stop ? ` ◄ ${stop}` : ''} ◄ ${dest}`;
      appData.routes.push({ name, origin, stop, dest, purpose: 'תפקיד', tripType: 'נסיעה מנהלתית' });
      extState.selectedRouteIdx = String(appData.routes.length - 1);
      extState.quickOrigin = origin;
      extState.quickStop = stop;
      extState.quickDest = dest;
      saveData();
      showToast('המסלול נשמר ✓');
      render();
    });

    shadow.getElementById('btn-add-veh').addEventListener('click', () => {
      const name = shadow.getElementById('new-veh-name').value.trim();
      const plate = shadow.getElementById('new-veh-plate').value.trim();
      if (!name || !plate) { showToast('יש למלא כינוי ומספר רכב'); return; }
      appData.vehicles.push({ name, plate });
      extState.selectedVehiclePlate = plate;
      saveData();
      showToast('הרכב נשמר ✓');
      render();
    });

    shadow.getElementById('btn-add-person').addEventListener('click', () => {
      const name = shadow.getElementById('new-person-name').value.trim();
      const id = shadow.getElementById('new-person-id').value.replace(/\D/g, '').slice(0, 9);
      if (!name || id.length !== 9) { showToast('יש למלא שם ות"ז בת 9 ספרות'); return; }
      if (isPlaceholderPersonName({ name })) { showToast('יש להזין שם מלא תקין'); return; }
      const exIdx = appData.people.findIndex(p => p && String(p.id || '').replace(/\D/g, '') === id);
      if (exIdx !== -1) { const pv = appData.people[exIdx]; const up = Object.assign({}, pv, { id, name }); delete up.needsName; appData.people[exIdx] = up; }
      else appData.people.push({ name, id, role: 'צוות' });
      if (exIdx === -1 && !extState.dispPersonId) extState.dispPersonId = id;
      saveData();
      showToast('איש הצוות נשמר ✓');
      render();
    });

    shadow.querySelectorAll('[data-del-route]').forEach(b => b.addEventListener('click', () => {
      const idx = Number(b.getAttribute('data-del-route'));
      appData.routes.splice(idx, 1);
      if (extState.selectedRouteIdx !== '') {
        const cur = Number(extState.selectedRouteIdx);
        if (cur === idx) extState.selectedRouteIdx = appData.routes.length ? '0' : '';
        else if (cur > idx) extState.selectedRouteIdx = String(cur - 1);
      }
      saveData();
      render();
    }));

    shadow.querySelectorAll('[data-edit-veh]').forEach(b => b.addEventListener('click', () => {
      const idx = Number(b.getAttribute('data-edit-veh'));
      const v = appData.vehicles[idx];
      if (!v) return;
      const newName = window.prompt(`הזן כינוי לרכב ${v.plate}:`, v.name || 'רכב');
      if (newName === null) return;
      const cleanName = newName.trim() || 'רכב';
      v.name = cleanName;
      if (Array.isArray(appData.recentVehicles)) {
        for (const rv of appData.recentVehicles) {
          if (rv && String(rv.plate || '').trim() === String(v.plate || '').trim()) {
            rv.name = cleanName;
          }
        }
      }
      saveData();
      showToast('כינוי הרכב עודכן ✓');
      render();
    }));

    shadow.querySelectorAll('[data-del-veh]').forEach(b => b.addEventListener('click', () => {
      const idx = Number(b.getAttribute('data-del-veh'));
      const rem = appData.vehicles.splice(idx, 1)[0];
      if (rem) {
        if (Array.isArray(appData.recentVehicles)) {
          appData.recentVehicles = appData.recentVehicles.filter(x => x && String(x.plate || '').trim() !== String(rem.plate || '').trim());
        }
        if (extState.selectedVehiclePlate === rem.plate) {
          extState.selectedVehiclePlate = getSortedVehicles()[0]?.plate || '';
        }
      }
      saveData();
      render();
    }));

    shadow.querySelectorAll('[data-name-person]').forEach(b => b.addEventListener('click', () => {
      const p = appData.people[Number(b.getAttribute('data-name-person'))];
      if (!p) return;
      const idEl = shadow.getElementById('new-person-id'); const nmEl = shadow.getElementById('new-person-name');
      if (idEl) idEl.value = String(p.id || '').replace(/\D/g, '').slice(0, 9);
      if (nmEl) { nmEl.value = ''; try { nmEl.scrollIntoView({ block: 'center' }); nmEl.focus(); } catch (_) {} }
    }));
    (function () {
      const idEl = shadow.getElementById('new-person-id'); const nmEl = shadow.getElementById('new-person-name');
      if (!idEl || !nmEl) return;
      idEl.addEventListener('input', () => {
        const id = idEl.value.replace(/\D/g, '').slice(0, 9);
        if (id.length !== 9 || nmEl.value.trim()) return;
        const p = (appData.people || []).find(x => x && String(x.id || '').replace(/\D/g, '') === id);
        if (p && !isPlaceholderPersonName(p)) nmEl.value = String(p.name || '').replace(/\s*\([^)]*\)\s*$/, '');
      });
    })();

    shadow.querySelectorAll('[data-del-person]').forEach(b => b.addEventListener('click', () => {
      const idx = Number(b.getAttribute('data-del-person'));
      const rem = appData.people.splice(idx, 1)[0];
      if (rem) {
        if (extState.driverPersonId === rem.id) extState.driverPersonId = appData.people[0]?.id || '';
        if (extState.cmdPersonId === rem.id) extState.cmdPersonId = appData.people[0]?.id || '';
        if (extState.dispPersonId === rem.id) extState.dispPersonId = appData.people[0]?.id || '';
      }
      saveData();
      render();
    }));

    shadow.getElementById('btn-export-cfg').addEventListener('click', async () => {
      const payload = JSON.stringify({
        v: 1,
        routes: appData.routes,
        vehicles: appData.vehicles,
        people: appData.people,
        customSelectors: appData.customSelectors
      });
      await copyToClipboard(payload, 'העתק את קוד השיתוף:');
      showToast('קוד היחידה הועתק ✓');
    });

    shadow.getElementById('btn-import-cfg').addEventListener('click', () => {
      const raw = window.prompt('הדבק כאן את קוד השיתוף שקיבלת:');
      if (!raw) return;
      try {
        const parsed = JSON.parse(raw.trim());
        if (!parsed || typeof parsed !== 'object') throw new Error('invalid');
        if (Array.isArray(parsed.routes)) appData.routes = parsed.routes;
        if (Array.isArray(parsed.vehicles)) appData.vehicles = parsed.vehicles;
        if (Array.isArray(parsed.people)) appData.people = parsed.people;
        if (parsed.customSelectors && typeof parsed.customSelectors === 'object') {
          appData.customSelectors = { ...appData.customSelectors, ...parsed.customSelectors };
        }
        saveData();
        showToast('הגדרות היחידה יובאו בהצלחה ✓');
        render();
      } catch (_) {
        showToast('קוד לא תקין');
      }
    });

    shadow.getElementById('btn-copy-dom-diag').addEventListener('click', async () => {
      const els = Array.from(document.querySelectorAll('input, select, textarea, mat-select, p-dropdown, ng-select, ion-select, [role="combobox"], [role="listbox"], button'))
        .filter(el => !el.closest('#sb-qf-host'))
        .slice(0, 45)
        .map(el => ({
          tag: el.tagName.toLowerCase(),
          type: el.getAttribute('type') || '',
          readOnly: Boolean(el.readOnly),
          disabled: Boolean(el.disabled),
          vis: isVisible(el),
          cls: maskIdsInDiagText(String(el.className || '')).slice(0, 60),
          lbl: maskIdsInDiagText(getAccessibleLabel(el)).slice(0, 50),
          valLen: String(el.value || '').length,
          txt: el.tagName === 'BUTTON' ? maskIdsInDiagText(String(el.textContent || '').trim()).slice(0, 25) : ''
        }));
      const report = maskIdsInDiagText(JSON.stringify({ v: SCRIPT_VERSION, url: maskIdsInDiagText(location.href), step: detectCurrentPageStep(), els }, null, 2));
      await copyToClipboard(report, 'העתק דוח אבחון:');
      showToast('דוח אבחון הדף הועתק ללוח ✓');
    });

    shadow.getElementById('btn-copy-qc-log').addEventListener('click', async () => {
      const txt = formatDiagLogForCopy(QUICK_CLOSE_LOG_KEY);
      await copyToClipboard(txt || '(לוג סגירה מהירה ריק)', 'העתק לוג סגירה מהירה:');
      showToast('לוג סגירה מהירה הועתק ללוח ✓');
    });

    shadow.getElementById('btn-copy-people-log').addEventListener('click', async () => {
      const txt = formatDiagLogForCopy(PEOPLE_SAVE_LOG_KEY);
      await copyToClipboard(txt || '(לוג שמירת צוות ריק)', 'העתק לוג שמירת צוות:');
      showToast('לוג שמירת צוות הועתק ללוח ✓');
    });

    shadow.getElementById('btn-copy-session-report').addEventListener('click', async () => {
      let vp = '';
      try { const vv = window.visualViewport; vp = (vv ? Math.round(vv.width) + 'x' + Math.round(vv.height) : window.innerWidth + 'x' + window.innerHeight); } catch (_) {}
      const txt = buildSessionReport({ step: extState.step, tab: extState.tab, viewport: vp, nativeSigAlert: (function () { try { return sessSanitize(String(window.AndroidTrip && window.AndroidTrip.getSigAlertDiag ? window.AndroidTrip.getSigAlertDiag() : ''), 600); } catch (_) { return ''; } })(), otaVersion: String(window.__SMARTBASE_QUICKFILL_VERSION__ || SCRIPT_VERSION) });
      await copyToClipboard(txt, 'העתק דוח הפעלה:');
      showToast('דוח הפעלה הועתק ללוח ✓');
    });

    shadow.getElementById('chk-sandbox-mode').addEventListener('change', e => {
      setSandboxMode(e.target.checked);
      showToast(e.target.checked ? '🛡️ מצב בדיקה בטוח הופעל — 0 הודעות לקצין הרכב' : 'מצב בדיקה כובה');
      render();
    });

    const openSimBtn = shadow.getElementById('btn-open-sim');
    if (openSimBtn) {
      openSimBtn.addEventListener('click', () => {
        closeDrawer();
        window.AndroidTrip && window.AndroidTrip.openSimulator();
      });
    }
    const openRealBtn = shadow.getElementById('btn-open-real-sb');
    if (openRealBtn) {
      openRealBtn.addEventListener('click', () => {
        closeDrawer();
        window.AndroidTrip && window.AndroidTrip.openRealSmartBase();
      });
    }
    const reqPermBtn = shadow.getElementById('btn-req-trip-perms');
    if (reqPermBtn) {
      reqPermBtn.addEventListener('click', () => {
        window.AndroidTrip && window.AndroidTrip.requestTripPermissions();
        showToast('מבקש הרשאות מיקום והתראות...');
      });
    }
    shadow.getElementById('btn-copy-ticket-diag').addEventListener('click', async () => {
      const meta = extractOpenTicketMeta();
      const crew = extractCrewFromOpenTicket();
      const telLinks = Array.from(document.querySelectorAll('a[href^="tel:"]'));
      const btns = Array.from(document.querySelectorAll('button, [role="button"], a'))
        .filter(b => !b.closest('#sb-qf-host') && isVisible(b))
        .slice(0, 25)
        .map(b => maskIdsInDiagText(b.textContent.trim()).slice(0, 40));
      const diag = maskIdsInDiagText(JSON.stringify({
        v: SCRIPT_VERSION,
        url: maskIdsInDiagText(sanitizeUrlForLog(location.href) + (location.hash || '')),
        meta: {
          isTicketPage: meta.isTicketPage,
          isFinished: meta.isFinished,
          hasYesArrived: meta.hasYesArrived,
          isPending: meta.isPending,
          hasRoute: Boolean(meta.route),
          hasPlate: Boolean(meta.plate),
          hasStartOdo: Boolean(meta.startOdo)
        },
        crewCount: crew.length,
        crewRoles: crew.map(c => ({ role: c.role, hasPhone: Boolean(c.phone) })),
        telLinkCount: telLinks.length,
        buttons: btns,
        step2Fields: inspectStep2OfficialFields(),
        step3Debug: {
          detectedStep: detectCurrentPageStep(),
          hasMissionCtx: Boolean(findMissionContext()),
          swipperViewIndex: (() => { const s = findSwipperContext(); return s && typeof s.viewIndex === 'number' ? s.viewIndex : null; })(),
          ackCount: Array.from(document.querySelectorAll('p, span, label, div')).filter(el => !el.closest('#sb-qf-host') && el.children.length <= 2 && el.textContent.trim().includes('קראתי והבנתי')).length,
          cbCount: Array.from(document.querySelectorAll('input[type="checkbox"]')).filter(c => !c.closest('#sb-qf-host')).length,
          visibleSavedText: hasVisibleText('שמרנו את המשימה שלך'),
          trace: (window.__SB_QF_STEP3_TRACE__ || []).slice(-15),
          autopilotTrace: (window.__SB_QF_AUTOPILOT_TRACE__ || []).slice(-20)
        },
        phoneCacheCount: Object.keys(window.__SB_QF_PHONE_CACHE__ || {}).length,
        apiSchemas: window.__SB_QF_API_LOG__ || [],
        blockedWrites: window.__SB_QF_BLOCKED_LOG__ || []
      }, null, 2));
      await copyToClipboard(diag, 'העתק מבנה API וכרטיס:');
      showToast('מבנה ה-API והכרטיס (ללא פרטים אישיים) הועתק ללוח ✓');
    });

    shadow.getElementById('btn-toggle-adv').addEventListener('click', () => {
      extState.showAdvanced = !extState.showAdvanced;
      render();
    });

    shadow.querySelectorAll('[data-cal]').forEach(btn => {
      btn.addEventListener('click', () => startCalibration(btn.getAttribute('data-cal')));
    });
    shadow.querySelectorAll('[data-cal-clear]').forEach(btn => {
      btn.addEventListener('click', () => {
        delete appData.customSelectors[btn.getAttribute('data-cal-clear')];
        saveData();
        render();
      });
    });
  }

  // ---------------------------------------------------------------------------
  // 6. Calibration Picker
  // ---------------------------------------------------------------------------
  function startCalibration(key) {
    const def = FIELD_DEFS.find(f => f.key === key);
    if (!def) return;
    extState.calibratingKey = key;
    closeDrawer();
    calibText.textContent = `גע בשדה: "${def.label}" בדף`;
    calibBanner.classList.add('show');
    document.addEventListener('click', onCalibrateClick, true);
  }

  function stopCalibration() {
    extState.calibratingKey = null;
    calibBanner.classList.remove('show');
    document.removeEventListener('click', onCalibrateClick, true);
  }

  function onCalibrateClick(evt) {
    if (!extState.calibratingKey) return;
    if (evt.target.closest && evt.target.closest('#sb-qf-host')) return;
    evt.preventDefault();
    evt.stopPropagation();

    const selector = buildUniqueSelector(evt.target);
    if (selector) {
      appData.customSelectors[extState.calibratingKey] = selector;
      saveData();
      highlightPageEl(evt.target);
      showToast('השדה כויל בהצלחה ✓');
    }
    stopCalibration();
    extState.tab = 'manage';
    extState.showAdvanced = true;
    openDrawer(false);
  }

  // ---------------------------------------------------------------------------
  // 7. Wire Events & Auto-Hide on Login Screen
  // ---------------------------------------------------------------------------
  function syncFabVisibility() {
    hideLegacyDemoFab();
    const url = (window.location.href || '').toLowerCase();
    const txt = document.body ? document.body.innerText : '';
    const isLoginScreen =
      url.includes('login') ||
      url.includes('auth') ||
      (txt.includes('מספר תעודת הזהות שלי') && txt.includes('התחברות') && !txt.includes('מילוי כרטיס עבודה'));
    const wantDisp = isLoginScreen ? 'none' : 'block';
    if (dock.style.display !== wantDisp) dock.style.display = wantDisp;
    try { clampBubble(); } catch (_) {}
    learnNamesFromSmartBaseState();
    scrapeOpenTicketNamesAndOdometer();
    try { syncSigAlertNative(); } catch (_) {}
  }

  // Signature-waiting alert: always on, no toggle. Native side watches for 10 minutes after each app use,
  // and for the whole trip while a trip is active. Here we only hand it the captured request.
  let lastSigAlertSig = '';
  let lastSigAlertDomAt = 0;
  function syncSigAlertNative() {
    if (!window.AndroidTrip || typeof window.AndroidTrip.setSigAlert !== 'function') return;
    const req = window.__SB_QF_MISSIONS_REQ__ || {};
    const myId = String((appData && appData.myId) || '').replace(/\D/g, '');
    if (!req.url || myId.length < 7) return;
    const payload = {
      apiUrl: String(req.url),
      authHeader: String(req.authHeader || ''),
      requestBody: typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {}),
      myId,
      ignoreTicketId: String(window.__SB_QF_LAST_CREATED_TICKET_ID__ || '')
    };
    const sig = payload.apiUrl + '|' + payload.authHeader + '|' + payload.requestBody + '|' + myId + '|' + payload.ignoreTicketId;
    if (sig === lastSigAlertSig) return;
    lastSigAlertSig = sig;
    window.AndroidTrip.setSigAlert(JSON.stringify(payload));
    try { sessRec('sigalert', 'config sent to native'); } catch (_) {}
  }
  // Auto-start the everyone-signed watch when the list shows an open ticket waiting for signatures (no button needed).
  let autoSignWatchKey = '';
  let lastAutoWatchGuard = '';
  let loggedPendingCardText = false;
  function logAutoWatchGuard(guard, extra) {
    const msg = 'auto-watch blocked: ' + guard + (extra ? ' (' + extra + ')' : '');
    if (lastAutoWatchGuard === msg) return;
    lastAutoWatchGuard = msg;
    try { sessRec('sigalert', msg); } catch (_) {}
  }
  function sanitizeCardTextForLog(rawText) {
    const fieldBoundary = '(?=$|\\s+(?:תאריך|שעת|מסלול|נסיעה|בהמתנה|ממתי(?:ן|נה|נים|נות)|מחכה|בנסיעה|הסתיי|הושל|חתימה|כן,\\s*הגעתי|מס[\'\\u05F3״]?\\s*(?:נסיעה|רכב)|ק["״׳\']?מ|סטטוס|שם\\s+ה?נהג|מפקד\\s+משימה|מפקד\\s+משלח|ה?נהג\\s*[-–:]|ה?משלח\\s*[-–:]|נפתח\\s+(?:ע["״׳\']?י|על\\s+ידי)|נוצר\\s+(?:ע["״׳\']?י|על\\s+ידי)))';
    const labeledNameRe = new RegExp(
      '((?:שם\\s+ה?נהג|שם\\s+מלא|מפקד\\s+משימה|מפקד\\s+משלח|ה?נהג|ה?משלח|מאשר|חותם|יוצר(?:\\s+הבקשה)?|driver|commander|dispatcher)\\s*[-–:|]\\s*|(?:' +
      'נפתח|נוצר)\\s+(?:ע["״׳\']?י|על\\s+ידי)\\s*[-–:]?\\s*)(.+?)' + fieldBoundary,
      'gi'
    );
    const waitingRoleOnlyRe = /^(?:ה?מפקד(?:\s+(?:משימה|משלח))?|ה?נהג|ה?משלח|ה?צוות|ה?גורמים)$/;
    const waitingForRe = new RegExp(
      '((?:ממתי(?:ן|נה|נים|נות)|מחכה)\\s+ל(?:חתימת|חתימה\\s+של)\\s+)(.+?)' + fieldBoundary,
      'g'
    );
    const parenRoleRe = /^(.+?)\s*(\((?:ה?נהג|מפקד\s+משימה|מפקד\s+משלח|ה?משלח)\))$/;
    const lines = String(rawText || '').split(/\r?\n/);
    const cleaned = lines.map(line => {
      let s = line.trim();
      if (!s) return '';
      s = s.replace(labeledNameRe, '$1<name>');
      s = s.replace(waitingForRe, (m, prefix, who) => {
        const w = String(who || '').trim();
        return waitingRoleOnlyRe.test(w) ? m : (prefix + '<name>');
      });
      s = s.replace(parenRoleRe, '<name> $2');
      return s;
    }).filter(Boolean).join(' ');
    return cleaned.replace(/\s+/g, ' ').trim();
  }
  function logPendingCardTextOnce(card) {
    if (loggedPendingCardText || !card) return;
    loggedPendingCardText = true;
    const raw = sanitizeCardTextForLog(card.innerText || card.textContent || '');
    if (!raw) return;
    const safe = sessSanitize(raw, 140);
    try { sessRec('sigalert', 'card-text: ' + safe); } catch (_) {}
    try { console.log('[SmartBase QF] pending card textContent:', sessSanitize(raw, 240)); } catch (_) {}
  }
  function autoStartSignWatchFromList() {
    try {
      if (!window.AndroidTrip || typeof window.AndroidTrip.startSignWatch !== 'function') {
        logAutoWatchGuard('no-AndroidTrip');
        return;
      }
      if (!/smartbase\.digital\.idf\.il/i.test(location.hostname)) {
        logAutoWatchGuard('not-smartbase-host');
        return;
      }
      if (extState.open) { logAutoWatchGuard('drawer-open'); return; }
      if (cosignInProgress) { logAutoWatchGuard('cosign-in-progress'); return; }
      if (isAutopilotRunning) { logAutoWatchGuard('autopilot'); return; }
      if (quickCloseInProgress) { logAutoWatchGuard('quick-close'); return; }
      if (appData && appData.autoOpenTicketAfterSave === false) { logAutoWatchGuard('autoOpenTicketAfterSave-off'); return; }
      if (getLiveTripState().active) { logAutoWatchGuard('trip-active'); return; }
      if (getNativeSignWatchState().active || getSignWatchState().active || signWatchArmInFlight) { logAutoWatchGuard('watch-active'); return; }

      // Path A: inside an open pending ticket page
      const meta = extractOpenTicketMeta();
      if (meta.isTicketPage) {
        if (meta.isFinished) { logAutoWatchGuard('finished-text-match', 'ticket'); return; }
        if (meta.hasYesArrived) { logAutoWatchGuard('hasYesArrived', 'ticket'); return; }
        if (!meta.isPending) { logAutoWatchGuard('no-pending-card', 'ticket'); return; }
        const cached = pickNewestMissionFromCache({ ticketId: meta.ticketId, plate: meta.plate, route: meta.route, preferPending: true, pendingOnly: true });
        if (cached && cached.isClosed) { logAutoWatchGuard('finished-text-match', 'ticket-cache'); return; }
        const tid = String(meta.ticketId || (cached ? cached.id : '') || '');
        const routeVal = meta.route || (cached ? cached.route : '');
        const key = tid || (routeVal ? 't:' + routeVal : 'ticket');
        if (autoSignWatchKey === key) { logAutoWatchGuard('duplicate-key', key); return; }
        autoSignWatchKey = key;
        lastAutoWatchGuard = '';
        startPendingSignWatcher({
          ticketId: tid,
          plate: meta.plate || (cached ? cached.plate : ''),
          route: routeVal,
          startOdo: meta.startOdo || (cached ? cached.startOdo : 0),
          ticketUrl: tid ? `${location.origin}/#/task/${tid}` : location.href,
          isOtherPersonsTicket: true
        });
        try { sessRec('sigalert', 'auto-started sign watch from ticket' + (tid ? ' id=' + tid : '')); } catch (_) {}
        return;
      }

      // Path B: on the requests list
      const li = detectRequestsListTicketState();
      if (!li.onList) { logAutoWatchGuard('not-on-list'); return; }
      const card = findFirstPendingTicketCard();
      if (!card) {
        if (li.hasYesArrived) { logAutoWatchGuard('hasYesArrived'); return; }
        const fallbackCard = document.querySelector('[data-sim-ticket-card], .MuiCard-root, .MuiPaper-root');
        if (fallbackCard && !fallbackCard.closest('#sb-qf-host')) logPendingCardTextOnce(fallbackCard);
        logAutoWatchGuard('no-pending-card');
        return;
      }
      logPendingCardTextOnce(card);
      const cardTxt = String(card.innerText || card.textContent || '');
      if (collectYesArrivedCandidates(card).length > 0 || isYesArrivedText(cardTxt)) {
        logAutoWatchGuard('hasYesArrived');
        return;
      }
      const cleanedCardTxt = stripStepperStageLabels(cardTxt);
      const cardHasPendingEvidence = PENDING_STATUS_TEXT_RE.test(cleanedCardTxt) || Boolean(findCosignButton());
      // A real end-km reading always means finished; a finished WORD only means finished when the
      // card shows no pending evidence (pending status text or a sign button veto it, as before).
      if (END_KM_TEXT_RE.test(cleanedCardTxt) || (!cardHasPendingEvidence && FINISHED_TICKET_TEXT_RE.test(cleanedCardTxt))) {
        logAutoWatchGuard('finished-text-match');
        return;
      }
      const routeVal = extractRouteFromCardText(cardTxt) || (!li.hasYesArrived ? li.route : '') || '';
      const domTid = extractCardTicketId(card, card) || (!li.hasYesArrived ? li.ticketId : '') || '';
      const cached = pickNewestMissionFromCache({ ticketId: domTid, route: routeVal, preferPending: true, pendingOnly: true });
      if (cached && cached.isClosed) {
        logAutoWatchGuard('finished-text-match', 'list-cache');
        return;
      }
      const tid = String(domTid || (cached ? cached.id : '') || '');
      const key = tid || (routeVal ? 'r:' + routeVal : 'list');
      if (autoSignWatchKey === key) {
        logAutoWatchGuard('duplicate-key', key);
        return;
      }
      autoSignWatchKey = key;
      lastAutoWatchGuard = '';
      startPendingSignWatcher({
        ticketId: tid,
        plate: cached ? cached.plate : '',
        route: routeVal || (cached ? cached.route : ''),
        startOdo: cached ? cached.startOdo : 0,
        ticketUrl: tid ? `${location.origin}/#/task/${tid}` : `${location.origin}/#/home/requests`,
        isOtherPersonsTicket: true
      });
      try { sessRec('sigalert', 'auto-started sign watch from list' + (tid ? ' id=' + tid : '')); } catch (_) {}
    } catch (_) {}
  }
  function sigAlertDomFallback() {
    try {
      if (Date.now() - lastSigAlertDomAt < 120000) return;
      if (!/#\/home\/requests/.test(location.hash || '') && !/requests/.test(location.hash || '')) return;
      if (!findCosignButton()) return;
      lastSigAlertDomAt = Date.now();
      try { navigator.vibrate && navigator.vibrate([300, 150, 300]); } catch (_) {}
      try { playChime(); } catch (_) {}
      try { showToast('כרטיס מחכה לחתימה שלך'); } catch (_) {}
      try { sessRec('sigalert', 'DOM: pending signature button visible'); } catch (_) {}
    } catch (_) {}
  }

  applyTheme();
  syncSandboxBanner();
  syncFabVisibility();
  tickWatcherAndHud();
  window.addEventListener('hashchange', () => setTimeout(() => { syncFabVisibility(); tickWatcherAndHud(); }, 250));
  setInterval(syncFabVisibility, 1200);
  setInterval(tickWatcherAndHud, 1000);

  // ---- Docked bubble: drag, snap to edge, remember position, expand/collapse ----
  const BUBBLE_KEY = 'sbqf_bubble_v1';
  const bubbleState = (function () {
    let s = { side: 'l', y: 0.35 };
    try {
      const p = JSON.parse(localStorage.getItem(BUBBLE_KEY) || 'null');
      if (p && (p.side === 'l' || p.side === 'r') && typeof p.y === 'number') s = { side: p.side, y: p.y };
    } catch (_) {}
    return s;
  })();
  function bubbleViewportH() {
    const vv = window.visualViewport;
    return Math.max(200, Math.min(window.innerHeight || 600, vv && vv.height ? vv.height : 9999));
  }
  function clampBubble() {
    const h = bubbleViewportH();
    const minTop = 64;                       // below the status bar / header
    const maxTop = Math.max(minTop, h - 150); // above the bottom navigation and the 'new action' button
    let top = Math.round(bubbleState.y * (window.innerHeight || h));
    top = Math.min(maxTop, Math.max(minTop, top));
    dock.style.top = top + 'px';
    dock.classList.toggle('side-r', bubbleState.side === 'r');
    if (dock.classList.contains('open')) {
      // keep the expanded panel fully on screen (never under the keyboard or the bottom bar)
      const ph = dockPanel.offsetHeight || 0;
      const over = top + ph - (h - 80);
      dockPanel.style.top = over > 0 ? Math.max(-(top - 64), -over) + 'px' : '0px';
    }
  }
  function setBubbleOpen(open) {
    dock.classList.toggle('open', Boolean(open));
    dockPanel.style.top = '0px';
    clampBubble();
    try { sessRec('bubble', open ? 'open' : 'closed'); } catch (_) {}
  }
  function saveBubble() {
    try { localStorage.setItem(BUBBLE_KEY, JSON.stringify(bubbleState)); } catch (_) {}
  }
  (function initBubbleDrag() {
    let startX = 0, startY = 0, startTop = 0, dragging = false, down = false, pid = null;
    fab.addEventListener('pointerdown', e => {
      down = true; dragging = false; pid = e.pointerId;
      startX = e.clientX; startY = e.clientY; startTop = parseFloat(dock.style.top) || 0;
      try { fab.setPointerCapture(e.pointerId); } catch (_) {}
    });
    fab.addEventListener('pointermove', e => {
      if (!down) return;
      const dx = e.clientX - startX, dy = e.clientY - startY;
      if (!dragging && Math.hypot(dx, dy) > 8) { dragging = true; dock.classList.remove('open'); }
      if (!dragging) return;
      bubbleState.y = (startTop + dy) / (window.innerHeight || 1);
      bubbleState.side = e.clientX > (window.innerWidth || 360) / 2 ? 'r' : 'l';
      clampBubble();
    });
    const end = e => {
      if (!down) return;
      down = false;
      try { fab.releasePointerCapture(pid); } catch (_) {}
      if (dragging) { saveBubble(); dragging = false; fab.__justDragged = Date.now(); }
    };
    fab.addEventListener('pointerup', end);
    fab.addEventListener('pointercancel', end);
  })();
  fab.addEventListener('click', () => {
    if (fab.__justDragged && Date.now() - fab.__justDragged < 400) return;
    setBubbleOpen(!dock.classList.contains('open'));
  });
  dockPanel.querySelector('#qp-fill').addEventListener('click', () => { setBubbleOpen(false); openDrawer(true); });
  // tap outside (on the page) collapses the panel; the page still gets its tap
  window.addEventListener('pointerdown', e => {
    if (!dock.classList.contains('open')) return;
    let inside = false;
    try { inside = e.composedPath().some(n => n === host || n === dock); } catch (_) {}
    if (!inside) setBubbleOpen(false);
  }, true);
  // pressing an action in the panel collapses it so the page is free again
  dockPanel.addEventListener('click', e => {
    const b = e.target && e.target.closest ? e.target.closest('.hud-btn') : null;
    if (b && b.id !== 'qp-fill') setTimeout(() => setBubbleOpen(false), 150);
  });
  window.addEventListener('resize', () => { try { clampBubble(); } catch (_) {} });
  if (window.visualViewport) window.visualViewport.addEventListener('resize', () => { try { clampBubble(); } catch (_) {} });
  clampBubble();
  closeBtn.addEventListener('click', closeDrawer);
  drawer.addEventListener('click', e => { if (e.target === drawer) closeDrawer(); });
  calibCancel.addEventListener('click', () => { stopCalibration(); openDrawer(false); });

  themeBtn.addEventListener('click', () => {
    appData.theme = appData.theme === 'dark' ? 'light' : 'dark';
    saveData();
    applyTheme();
  });

  shadow.getElementById('tab-fill').addEventListener('click', () => { extState.tab = 'fill'; render(); });
  shadow.getElementById('tab-trip').addEventListener('click', () => { extState.tab = 'trip'; render(); });
  shadow.getElementById('tab-manage').addEventListener('click', () => { extState.tab = 'manage'; render(); });

  shadow.querySelectorAll('.step-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      if (acClickSwallowed()) return;
      extState.step = Number(btn.getAttribute('data-step'));
      render();
    });
  });

  // A brand-new finger-down outside a dropdown list is a real tap, not a ghost click: stop swallowing.
  shadow.addEventListener('pointerdown', e => {
    try { if (!(e.target && e.target.closest && e.target.closest('.ac-list'))) acSwallowClicksUntil = 0; } catch (_) {}
  }, true);

  sessInstallHooks(document, window, shadow);
})();
