// ==UserScript==
// @name         SmartBase מילוי מהיר לכרטיס עבודה
// @namespace    https://smartbase-quickfill.local/
// @version      3.5.0
// @description  מילוי מהיר של כרטיסי עבודה ב-SmartBase: חיפוש והשלמה אוטומטית, אישור וחתימה יציבים בשלב 3, מעקב חתימות ברקע גם במסך נעול, GPS וסגירה מהירה.
// @author       SmartBase QuickFill
// @downloadURL  https://raw.githubusercontent.com/akunh1211/smartbase-quickfill/main/smartbase-quickfill.user.js
// @updateURL    https://raw.githubusercontent.com/akunh1211/smartbase-quickfill/main/smartbase-quickfill.user.js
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

  const SCRIPT_VERSION = '3.5.0';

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
      const migratedPurposes = Array.isArray(parsed.recentPurposes)
        ? parsed.recentPurposes.filter(x => x && TRIP_PURPOSES.includes(x.value))
        : Object.keys(legacyCounts)
            .filter(p => TRIP_PURPOSES.includes(p))
            .sort((a, b) => Number(legacyCounts[b] || 0) - Number(legacyCounts[a] || 0))
            .map((value, i) => ({ value, ts: Date.now() - i * 1000 }));
      const recentVehicles = Array.isArray(parsed.recentVehicles) ? parsed.recentVehicles : [];
      const vehicles = Array.isArray(parsed.vehicles) ? parsed.vehicles.slice() : [];
      for (const rv of recentVehicles) {
        const p = String(rv && rv.plate || '').trim();
        if (p.length >= 4 && !vehicles.some(v => String(v.plate || '').trim() === p)) {
          vehicles.push({ name: String(rv.name || '').trim() || 'רכב', plate: p });
        }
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
        if (!/\/workcard\/api\/mission\/getMissionsByUser\b/i.test(uStr)) return;
        const absUrl = new URL(uStr, location.origin).href;
        window.__SB_QF_MISSIONS_REQ__ = {
          url: absUrl,
          authHeader: authHdr ? String(authHdr) : '',
          body: typeof reqBody === 'string' && reqBody.trim() ? reqBody : '{}'
        };
      } catch (_) {}
    };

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

  function getSortedTripPurposes() {
    const recents = Array.isArray(appData.recentPurposes) ? appData.recentPurposes : [];
    const seen = new Set();
    const ordered = [];
    for (const item of recents) {
      if (item && item.value && TRIP_PURPOSES.includes(item.value) && !seen.has(item.value)) {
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
    ].slice(0, 20);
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

  function ensureVehicleSaved(plate, nickname) {
    const cleanPlate = String(plate || '').trim();
    if (cleanPlate.length < 4) return false;
    if (!Array.isArray(appData.vehicles)) appData.vehicles = [];
    if (!appData.vehicles.some(v => String(v.plate || '').trim() === cleanPlate)) {
      appData.vehicles.push({ name: String(nickname || '').trim() || 'רכב', plate: cleanPlate });
      return true;
    }
    return false;
  }

  function recordVehicleUsage(plate, nickname) {
    const cleanPlate = String(plate || '').trim();
    if (!cleanPlate) return;
    ensureVehicleSaved(cleanPlate, nickname);
    const saved = (appData.vehicles || []).find(v => String(v.plate || '').trim() === cleanPlate);
    const name = String(nickname || (saved && saved.name) || '').trim();
    if (!Array.isArray(appData.recentVehicles)) appData.recentVehicles = [];
    appData.recentVehicles = [
      { plate: cleanPlate, name, ts: Date.now() },
      ...appData.recentVehicles.filter(x => x && x.plate !== cleanPlate)
    ].slice(0, 12);
    saveData();
  }

  function getSortedVehicles() {
    const recents = Array.isArray(appData.recentVehicles) ? appData.recentVehicles : [];
    const savedMap = new Map((appData.vehicles || []).map(v => [String(v.plate || '').trim(), v]));
    const seen = new Set();
    const list = [];

    for (const r of recents) {
      const p = String(r && r.plate || '').trim();
      if (!p || seen.has(p)) continue;
      seen.add(p);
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
    driverChoice: 'me',
    driverPersonId: getSortedPeople()[0]?.id || '',
    driverCustomId: '',
    cmdChoice: 'me',
    cmdPersonId: getSortedPeople()[0]?.id || '',
    cmdCustomId: '',
    dispChoice: 'person',
    dispPersonId: getSortedPeople()[0]?.id || '',
    dispCustomId: '',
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

  function safeReactClick(el) {
    if (!el) return false;
    const rp = getReactProps(el);
    if (rp && typeof rp.onClick === 'function') {
      try {
        rp.onClick({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el });
        return true;
      } catch (_) {}
    }
    robustClick(el);
    return true;
  }

  function apTrace(msg) {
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
    return String(s || '').replace(/['״"`]/g, '').replace(/\s+/g, ' ').trim();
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

  function upsertSavedPersonFullName(idVal, fullName, defaultRole) {
    const cleanId = String(idVal || '').replace(/\D/g, '');
    const cleanName = String(fullName || '').replace(/\s+/g, ' ').trim();
    if (cleanId.length !== 9 || cleanName.length < 2 || !/[\u0590-\u05FF]/.test(cleanName)) return false;
    if (cleanId === appData.myId) return false;

    const existing = appData.people.find(p => p.id === cleanId);
    if (existing) {
      const isPlaceholder =
        Boolean(existing.needsName) ||
        existing.name === 'ממתין לשם' ||
        /^(משלח|נהג|מפקד משימה)\s*\(\d{4}\)$/.test(String(existing.name || '').trim());
      if (isPlaceholder && existing.name !== cleanName) {
        existing.name = cleanName;
        existing.needsName = false;
        return cleanName;
      }
      return false;
    }
    appData.people.push({ name: cleanName, id: cleanId, role: defaultRole || 'צוות', needsName: false });
    return cleanName;
  }

  function learnNamesFromSmartBaseState() {
    let learned = [];
    try {
      const missionCtx = findMissionContext();
      if (missionCtx && missionCtx.officials && typeof missionCtx.officials === 'object') {
        const roleLabels = { 1: 'נהג', 2: 'מפקד משלח', 3: 'מפקד משימה', 4: 'מפקד לילה' };
        for (const [factorId, off] of Object.entries(missionCtx.officials)) {
          if (!off || !off.id) continue;
          const full = `${off.firstName || ''} ${off.lastName || ''}`.replace(/\s+/g, ' ').trim();
          const savedName = upsertSavedPersonFullName(off.id, full, roleLabels[factorId] || 'צוות');
          if (savedName) learned.push(savedName);
        }
      }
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
            if (item && item.tz && item.displayName) {
              const savedName = upsertSavedPersonFullName(item.tz, item.displayName, role);
              if (savedName) learned.push(savedName);
            }
          }
        }
      }
    } catch (_) {}

    if (learned.length > 0) {
      if (appData.pendingNameLookup) {
        for (const k of Object.keys(appData.pendingNameLookup)) {
          const p = appData.people.find(x => x.id === appData.pendingNameLookup[k]);
          if (p && !p.needsName) delete appData.pendingNameLookup[k];
        }
      }
      saveData();
      showToast(`✓ שם מלא נשמר אוטומטית: ${learned.join(', ')}`);
    }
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
        if (Date.now() - start >= timeoutMs) { resolve(null); return; }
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
    if (cleanId.length !== 9 || cleanId === appData.myId) return;

    if (!appData.pendingNameLookup || typeof appData.pendingNameLookup !== 'object') {
      appData.pendingNameLookup = {};
    }
    appData.pendingNameLookup[roleKey] = cleanId;

    const existing = appData.people.find(p => p.id === cleanId);
    if (!existing) {
      appData.people.push({ name: 'ממתין לשם', id: cleanId, role: roleLabel, needsName: true });
      showToast(`ת"ז ${cleanId} נשמרה — השם יושלם אוטומטית בפתיחת הכרטיס`);
    }
    saveData();
  }

  // Automatically pulls real Hebrew names from an open SmartBase work ticket ("צוות משימה")
  // and updates any saved person who entered a new ID without a name!
  function scrapeOpenTicketNamesAndOdometer() {
    const bodyText = document.body ? document.body.innerText : '';
    if (!bodyText.includes('צוות משימה')) return;

    const roleMap = [
      { key: 'driver', label: 'נהג' },
      { key: 'disp', label: 'מפקד משלח' },
      { key: 'cmd', label: 'מפקד משימה' }
    ];

    let updatedNames = [];

    for (const role of roleMap) {
      const pendingId = appData.pendingNameLookup && appData.pendingNameLookup[role.key];
      // Also check if any saved person has needsName:true for this role
      const isPlaceholderName = (p) =>
        Boolean(p.needsName) ||
        p.name === 'ממתין לשם' ||
        /^(משלח|נהג|מפקד משימה)\s*\(\d{4}\)$/.test(String(p.name || '').trim());

      const targetPerson =
        (pendingId && appData.people.find(p => p.id === pendingId)) ||
        appData.people.find(p => isPlaceholderName(p) && (p.role === role.label || (role.key === 'disp' && p.role === 'משלח')));

      if (!targetPerson) continue;

      // Find the exact role label element (e.g. "מפקד משלח", "נהג", "מפקד משימה") under "צוות משימה"
      const roleNodes = Array.from(document.querySelectorAll('*'))
        .filter(el => isVisible(el) && el.children.length === 0 && el.textContent.trim() === role.label);

      for (const roleNode of roleNodes) {
        // Look at previous sibling or parent's children for the Hebrew full name right above the role label
        let nameText = '';
        if (roleNode.previousElementSibling && isVisible(roleNode.previousElementSibling)) {
          nameText = roleNode.previousElementSibling.textContent.trim();
        }
        if (!nameText && roleNode.parentElement) {
          const sibTexts = Array.from(roleNode.parentElement.children)
            .filter(c => c !== roleNode && isVisible(c))
            .map(c => c.textContent.trim())
            .filter(t => t.length >= 3 && t.length <= 40 && /[\u0590-\u05FF]/.test(t) && !t.includes('ענ"א') && !t.includes('ק"מ'));
          if (sibTexts.length > 0) nameText = sibTexts[0];
        }

        if (nameText && nameText.length >= 3 && /[\u0590-\u05FF]/.test(nameText) && nameText !== role.label) {
          const prevName = targetPerson.name;
          if (targetPerson.needsName || prevName === 'ממתין לשם' || prevName.includes('(')) {
            targetPerson.name = nameText;
            targetPerson.needsName = false;
            if (appData.pendingNameLookup && appData.pendingNameLookup[role.key] === targetPerson.id) {
              delete appData.pendingNameLookup[role.key];
            }
            updatedNames.push(nameText);
            break;
          }
        }
      }
    }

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

    if (updatedNames.length > 0) {
      saveData();
      showToast(`✓ שם נשמר מהכרטיס: ${updatedNames.join(', ')}`);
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

      .quickfill-fab {
        position: fixed;
        top: 58px;
        right: 10px;
        z-index: 2147483646;
        background: linear-gradient(135deg, #0f172a 0%, #312e81 100%);
        color: #ffffff;
        border: 1.5px solid #818cf8;
        border-radius: 9999px;
        padding: 7px 13px;
        font-size: 12px;
        font-weight: 800;
        box-shadow: 0 6px 18px rgba(15, 23, 42, 0.35);
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 5px;
        transition: transform 0.15s ease;
      }
      .quickfill-fab:active { transform: scale(0.95); }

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
        margin-bottom: 6px;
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
        top: 16px;
        left: 50%;
        transform: translateX(-50%);
        z-index: 2147483647;
        background: #0f172a;
        color: #ffffff;
        border: 1px solid #4f46e5;
        font-size: 13px;
        font-weight: 800;
        padding: 10px 18px;
        border-radius: 16px;
        box-shadow: 0 12px 28px rgba(0,0,0,0.45);
        max-width: 92vw;
        text-align: center;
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
        position: fixed;
        bottom: 66px;
        right: 10px;
        left: 10px;
        margin: 0 auto;
        max-width: 460px;
        z-index: 2147483645;
        background: rgba(11, 16, 29, 0.94);
        color: #f8fafc;
        border: 1.5px solid #4c43c7;
        border-radius: 18px;
        padding: 9px 11px;
        box-shadow: 0 12px 30px rgba(2, 6, 23, 0.48);
        backdrop-filter: blur(8px);
        flex-direction: column;
        gap: 7px;
      }
      .ticket-hud.show { display: flex; }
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

    <button id="qf-fab" type="button" class="quickfill-fab">
      <span>⚡</span>
      <span>מילוי מהיר</span>
    </button>

    <div id="qf-ticket-hud" class="ticket-hud"></div>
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
    const allBtns = Array.from(document.querySelectorAll('button')).filter(b => !b.closest('#sb-qf-host'));
    for (const txt of list) {
      const btn = allBtns.find(b => isVisible(b) && b.textContent.trim() === txt) ||
                  allBtns.find(b => b.textContent.trim() === txt);
      if (btn) {
        safeReactClick(btn);
        highlightPageEl(btn);
        return btn;
      }
    }
    return null;
  }

  async function fillOfficialIdByFactorType(factorTypeId, rawId) {
    const cleanId = String(rawId || '').replace(/\D/g, '').slice(0, 9);
    if (!cleanId) return false;

    const idInput = await waitForCondition(() => {
      return (
        document.querySelector(`input[name="id"][id="${factorTypeId}"]`) ||
        document.querySelector(`input[id="${factorTypeId}"]:not([name="phone"])`) ||
        document.querySelector(`[id="id ${factorTypeId}"]`)
      );
    }, 1800, 100);

    if (!idInput) return false;

    let f = getReactFiber(idInput);
    for (let d = 0; f && d < 32; d++, f = f.return) {
      const mp = f.memoizedProps;
      if (mp && typeof mp.onInputChange === 'function') {
        await mp.onInputChange(null, cleanId, 'input');
        highlightPageEl(idInput);
        return true;
      }
    }

    setNativeInputValue(idInput, cleanId);
    idInput.dispatchEvent(new Event('blur', { bubbles: true }));
    return true;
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
        await triggerReactButtonByExactText(['אני נהג']);
        await delay(180);
      } else {
        await triggerReactButtonByExactText(['בחירת נהג']);
        await delay(220);
        const drvId = extState.driverPersonId === NEW_ID_VAL ? extState.driverCustomId : extState.driverPersonId;
        if (drvId) {
          await fillOfficialIdByFactorType(1, drvId);
          if (extState.driverPersonId === NEW_ID_VAL && drvId.length === 9) {
            registerPersonIdForAutoName(drvId, 'driver', 'נהג');
            extState.driverPersonId = drvId;
            extState.driverCustomId = '';
          }
        }
      }

      // 3. Mission Commander (FACTOR_TYPE_IDS.MISSION_COMMANDER = 3)
      if (extState.cmdChoice === 'me') {
        await triggerReactButtonByExactText(['אני מפקד משימה', 'אני מפקד']);
        await delay(180);
      } else {
        await triggerReactButtonByExactText(['בחירת מפקד משימה', 'בחירת מפקד']);
        await delay(220);
        const cmdId = extState.cmdPersonId === NEW_ID_VAL ? extState.cmdCustomId : extState.cmdPersonId;
        if (cmdId) {
          await fillOfficialIdByFactorType(3, cmdId);
          if (extState.cmdPersonId === NEW_ID_VAL && cmdId.length === 9) {
            registerPersonIdForAutoName(cmdId, 'cmd', 'מפקד משימה');
            extState.cmdPersonId = cmdId;
            extState.cmdCustomId = '';
          }
        }
      }

      // 4. Dispatcher / Meshaleah Commander (FACTOR_TYPE_IDS.MESHALEAH_COMMANDER = 2)
      //    Note: Privileged users (Keva/AAZ/Vehicle Officer) also get "אני מפקד משלח" / "בחירת מפקד משלח" toggle buttons!
      const dispId = extState.dispPersonId === NEW_ID_VAL ? extState.dispCustomId : extState.dispPersonId;
      const isDispMe = extState.dispChoice === 'me' || (extState.dispChoice !== 'person' && dispId && appData.myId && dispId === appData.myId);
      const hasSelfMeshaleahBtn = Array.from(document.querySelectorAll('button'))
        .some(b => !b.closest('#sb-qf-host') && (b.textContent.trim() === 'אני מפקד משלח' || b.textContent.trim() === 'אני משלח'));

      if (isDispMe) {
        if (hasSelfMeshaleahBtn) {
          await triggerReactButtonByExactText(['אני מפקד משלח', 'אני משלח']);
          await delay(180);
        } else if (appData.myId) {
          await fillOfficialIdByFactorType(2, appData.myId);
        }
      } else {
        if (hasSelfMeshaleahBtn) {
          await triggerReactButtonByExactText(['בחירת מפקד משלח', 'בחירת משלח']);
          await delay(220);
        }
        if (dispId) {
          await fillOfficialIdByFactorType(2, dispId);
          if (extState.dispPersonId === NEW_ID_VAL && dispId.length === 9) {
            registerPersonIdForAutoName(dispId, 'disp', 'מפקד משלח');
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
    // B. DOM Fallback (for smartbase.html local demo)
    // -------------------------------------------------------------------------
    if (extState.selectedVehiclePlate) {
      const plateEl = findField('plate');
      if (plateEl) {
        await fillSmartDropdownOrInput(plateEl, extState.selectedVehiclePlate);
        await waitForOverlayToClose();
      }
    }

    if (extState.driverChoice === 'me') {
      const btn = findButtonByText(['אני נהג']);
      if (btn) robustClick(btn);
      await delay(200);
      const drvEl = findField('driverId');
      if (drvEl && isVisible(drvEl) && appData.myId) setNativeInputValue(drvEl, appData.myId);
    } else {
      const btn = findButtonByText(['בחירת נהג']);
      if (btn) robustClick(btn);
      await delay(260);
      const drvId = extState.driverPersonId === NEW_ID_VAL ? extState.driverCustomId : extState.driverPersonId;
      const drvEl = findField('driverId');
      if (drvEl && drvId) {
        setNativeInputValue(drvEl, drvId);
        if (extState.driverPersonId === NEW_ID_VAL && drvId.length === 9) {
          registerPersonIdForAutoName(drvId, 'driver', 'נהג');
          extState.driverPersonId = drvId;
          extState.driverCustomId = '';
        }
      }
    }

    if (extState.cmdChoice === 'me') {
      const btn = findButtonByText(['אני מפקד משימה', 'אני מפקד']);
      if (btn) robustClick(btn);
      await delay(200);
      const cmdEl = findField('cmdId');
      if (cmdEl && isVisible(cmdEl) && appData.myId) setNativeInputValue(cmdEl, appData.myId);
    } else {
      const btn = findButtonByText(['בחירת מפקד משימה', 'בחירת מפקד']);
      if (btn) robustClick(btn);
      await delay(260);
      const cmdId = extState.cmdPersonId === NEW_ID_VAL ? extState.cmdCustomId : extState.cmdPersonId;
      const cmdEl = findField('cmdId');
      if (cmdEl && cmdId) {
        setNativeInputValue(cmdEl, cmdId);
        if (extState.cmdPersonId === NEW_ID_VAL && cmdId.length === 9) {
          registerPersonIdForAutoName(cmdId, 'cmd', 'מפקד משימה');
          extState.cmdPersonId = cmdId;
          extState.cmdCustomId = '';
        }
      }
    }

    if (extState.dispChoice === 'me') {
      const btn = findButtonByText(['אני מפקד משלח', 'אני משלח']);
      if (btn) robustClick(btn);
      await delay(180);
      const dispEl = findField('dispId');
      if (dispEl && isVisible(dispEl) && appData.myId) {
        setNativeInputValue(dispEl, appData.myId);
        dispEl.dispatchEvent(new Event('blur', { bubbles: true }));
      }
    } else {
      const btn = findButtonByText(['בחירת מפקד משלח', 'בחירת משלח']);
      if (btn) robustClick(btn);
      await delay(200);
      const dispId = extState.dispPersonId === NEW_ID_VAL ? extState.dispCustomId : extState.dispPersonId;
      if (dispId) {
        const dispEl = findField('dispId');
        if (dispEl) {
          setNativeInputValue(dispEl, dispId);
          dispEl.dispatchEvent(new Event('blur', { bubbles: true }));
          if (extState.dispPersonId === NEW_ID_VAL && dispId.length === 9) {
            registerPersonIdForAutoName(dispId, 'disp', 'מפקד משלח');
            extState.dispPersonId = dispId;
            extState.dispCustomId = '';
          }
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

  async function finishSignatureAndSave() {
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

    if (appData.autoSaveSign) {
      safeReactClick(saveBtn);
      showToast('✓ הכרטיס נחתם ונשמר — נסיעה טובה!');
      if (appData.autoOpenTicketAfterSave !== false) {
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

  function isExactYesArrivedText(txt) {
    return /^כן[,]?\s*הגעתי[!.]?$/.test(String(txt || '').trim());
  }

  function isDisplayedInDom(el) {
    if (!el || el.nodeType !== 1 || el.closest('#sb-qf-host')) return false;
    if (el.closest('[aria-hidden="true"], [hidden]')) return false;
    const st = window.getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  }

  function findYesArrivedButton() {
    const interactive = Array.from(document.querySelectorAll('button, [role="button"], a'))
      .filter(el => !el.closest('#sb-qf-host') && isVisible(el));
    let match = interactive.find(el => isExactYesArrivedText(el.textContent)) ||
                interactive.find(el => isYesArrivedText(el.textContent));
    if (match) return match;

    const textEls = Array.from(document.querySelectorAll('span, p, div'))
      .filter(el => !el.closest('#sb-qf-host') && el.children.length <= 4 && isVisible(el));
    match = textEls.find(el => isExactYesArrivedText(el.textContent));
    if (match) return match;

    // Fallback for elements scrolled below the fold at the bottom of the ticket page
    const offscreen = Array.from(document.querySelectorAll('button, [role="button"], a, span, p, div'))
      .filter(el => el.children.length <= 4 && isDisplayedInDom(el));
    return offscreen.find(el => isExactYesArrivedText(el.textContent)) || null;
  }

  function detectRequestsListTicketState() {
    const onList = location.hash.includes('/home/requests') || (hasVisibleText('עדכונים') && !extractOpenTicketMeta().isTicketPage);
    if (!onList) return { onList: false, hasYesArrived: false, hasPending: false, route: '', ticketId: '' };

    const yesBtn = findYesArrivedButton();
    let route = '';
    let ticketId = '';
    if (yesBtn) {
      let card = yesBtn.parentElement;
      for (let d = 0; card && d < 6; d++, card = card.parentElement) {
        const t = card.innerText || card.textContent || '';
        if (t.includes('נסיעה') && t.length < 500) {
          const idM = t.match(/נסיעה\s*(\d{4,10})/);
          const rtM = t.match(/מסלול הנסיעה\s*[-–:]\s*([^\n]+)/);
          if (idM) ticketId = idM[1];
          if (rtM) route = rtM[1].trim();
          break;
        }
      }
    }
    const bodyTxt = document.body ? document.body.innerText : '';
    const hasPending = bodyTxt.includes('בהמתנה') || bodyTxt.includes('מחכה לחתימה');
    return { onList: true, hasYesArrived: Boolean(yesBtn), hasPending, route, ticketId };
  }

  function findFirstPendingTicketCard() {
    const allEls = Array.from(document.querySelectorAll('[data-sim-ticket-card], .MuiCard-root, .MuiPaper-root, [role="button"], div, li'))
      .filter(el => {
        if (el.closest('#sb-qf-host') || !isVisible(el)) return false;
        const t = el.textContent || '';
        if (!t.includes('נסיעה') && !t.includes('מסלול')) return false;
        const hasStatus = t.includes('בהמתנה') || t.includes('ממתינה לאישור') || t.includes('מחכה לחתימה');
        if (!hasStatus) return false;
        const r = el.getBoundingClientRect();
        return r.height >= 60 && r.height <= 420 && r.width >= 200;
      });

    if (allEls.length === 0) return null;
    // Prefer direct simulator card or smallest MuiCard/MuiPaper/container matching a single card
    const singleCards = allEls.filter(el => {
      const count = (el.textContent.match(/נסיעה\s+\d+/g) || []).length;
      return count <= 1;
    });
    const pool = singleCards.length > 0 ? singleCards : allEls;
    pool.sort((a, b) => {
      const topDiff = a.getBoundingClientRect().top - b.getBoundingClientRect().top;
      if (Math.abs(topDiff) > 20) return topDiff;
      return a.textContent.length - b.textContent.length;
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
    const yesBtn = findYesArrivedButton();
    const hasEndOdoText = /ק"מ סופי\s*\d+/.test(txt);
    const hasPendingBadge = txt.includes('מחכה לחתימה') || txt.includes('טרם נחתם') || txt.includes('בהמתנה') || (txt.includes('ממתינה לאישור') && !yesBtn && !hasEndOdoText);
    const isFinished = hasEndOdoText || (!yesBtn && !hasPendingBadge && /סיום\s*\d{1,2}:\d{2}/.test(txt));

    const headerEl = Array.from(document.querySelectorAll('h1, h2, header'))
      .find(el => !el.closest('#sb-qf-host') && isVisible(el) && el.textContent.includes('נסיעה ל'));
    const titleMatch = headerEl ? headerEl.textContent.match(/נסיעה ל([^\n]+)/) : null;
    const plateMatch = txt.match(/מספר רכב\s*צ?-?\s*(\d{4,9})/);
    const odoStartMatch = txt.match(/ק"מ התחלתי\s*(\d{1,7})/);
    const idMatch = txt.match(/מס['״]?\s*נסיעה\s*(\d{4,10})/);

    return {
      isTicketPage: true,
      isFinished,
      hasYesArrived: Boolean(yesBtn),
      isPending: hasPendingBadge && !yesBtn && !isFinished,
      route: titleMatch ? `נסיעה ל${titleMatch[1].trim()}` : (extState.quickOrigin && extState.quickDest ? `${extState.quickOrigin} ◄ ${extState.quickDest}` : 'כרטיס עבודה'),
      plate: plateMatch ? plateMatch[1] : (extState.selectedVehiclePlate || ''),
      startOdo: odoStartMatch ? Number(odoStartMatch[1]) : Number((extState.quickOdometer || '0').replace(/\D/g, '') || 0),
      ticketId: idMatch ? idMatch[1] : ''
    };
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

  function haversineMeters(lat1, lon1, lat2, lon2) {
    const R = 6371000;
    const toRad = d => (d * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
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
        return JSON.parse(window.AndroidTrip.getTripState());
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
      estimatedOdo: startOdo > 0 ? startOdo + Math.round(km) : 0,
      idleMinutes: Math.max(0, Math.floor((now - (bt.lastMoveMs || now)) / 60000)),
      idleAlertShown: Boolean(bt.idleAlertShown),
      route: bt.route || '',
      plate: bt.plate || '',
      ticketUrl: bt.ticketUrl || ''
    };
  }

  function startBrowserTripWatcher() {
    if (browserGeoWatchId === null && navigator.geolocation) {
      try {
        browserGeoWatchId = navigator.geolocation.watchPosition(pos => {
          const bt = loadBrowserTrip();
          if (!bt.active) return;
          const c = pos.coords;
          if (c.accuracy && c.accuracy > 35) return;
          if (bt.lastLat == null) {
            bt.lastLat = c.latitude;
            bt.lastLng = c.longitude;
            saveBrowserTrip(bt);
            return;
          }
          const d = haversineMeters(bt.lastLat, bt.lastLng, c.latitude, c.longitude);
          if (d > 1500 || d < 12) return;
          bt.totalMeters = (bt.totalMeters || 0) + d;
          bt.lastLat = c.latitude;
          bt.lastLng = c.longitude;
          if (d >= 50) {
            bt.lastMoveMs = Date.now();
            bt.idleAlertShown = false;
          }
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
        lastLat: null,
        lastLng: null,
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

  async function executeQuickCloseOnPage(endOdo, targetUrl) {
    const cleanEnd = String(endOdo || '').replace(/\D/g, '').slice(0, 6);
    if (!cleanEnd) {
      showToast('יש להזין ק"מ סופי');
      return false;
    }
    if (targetUrl && location.href !== targetUrl && targetUrl.includes('#/')) {
      const hashPart = targetUrl.slice(targetUrl.indexOf('#/'));
      if (location.hash !== hashPart) {
        location.hash = hashPart;
        await delay(500);
      }
    }

    const yesBtn = await waitForCondition(findYesArrivedButton, 4500, 150);
    if (!yesBtn) {
      showToast('פתח את מסך הכרטיס ולחץ "כן, הגעתי" להשלמת הסגירה');
      return false;
    }
    try { yesBtn.scrollIntoView({ behavior: 'instant', block: 'center' }); } catch (_) {}
    await delay(150);
    safeReactClick(yesBtn);

    const endInput = await waitForCondition(() => {
      const simEl = document.getElementById('input-end-odometer');
      if (simEl && isVisible(simEl)) return simEl;
      const dlg = Array.from(document.querySelectorAll('.MuiDialog-root, [role="dialog"]'))
        .find(d => !d.closest('#sb-qf-host') && isVisible(d));
      if (!dlg) return null;
      return Array.from(dlg.querySelectorAll('input:not([type="hidden"]):not([type="checkbox"])')).find(isVisible) || null;
    }, 4500, 140);

    if (!endInput) {
      showToast('נלחץ "כן, הגעתי" — השלם ק"מ סופי במסך');
      return false;
    }

    const rpIn = getReactProps(endInput);
    if (rpIn && typeof rpIn.onChange === 'function') {
      try { rpIn.onChange({ target: { value: cleanEnd } }); } catch (_) {}
    }
    setNativeInputValue(endInput, cleanEnd);
    await delay(200);

    const dlgRoot = endInput.closest('.MuiDialog-root, [role="dialog"]') || document;
    const dlgBtns = Array.from(dlgRoot.querySelectorAll('button'))
      .filter(b => !b.closest('#sb-qf-host') && isVisible(b) && !b.disabled);
    const confirmCloseBtn =
      dlgBtns.find(b => /סיום נסיעה|סגירת כרטיס|סיום|שמירה|אישור|סגור|כן/.test(b.textContent.trim())) ||
      (dlgBtns.filter(b => !/^(ביטול|סגור|✕|x)$/i.test(b.textContent.trim())).length === 1
        ? dlgBtns.find(b => !/^(ביטול|סגור|✕|x)$/i.test(b.textContent.trim()))
        : null);

    if (confirmCloseBtn) {
      safeReactClick(confirmCloseBtn);
    }

    const trip = getLiveTripState();
    const plate = trip.plate || extractOpenTicketMeta().plate;
    if (plate) {
      if (!appData.lastOdometers) appData.lastOdometers = {};
      appData.lastOdometers[plate] = cleanEnd;
      saveData();
    }
    stopLiveTripTracking();
    setSignWatchState({ active: false });
    showToast(`✓ הכרטיס נסגר בהצלחה! (ק"מ סופי: ${cleanEnd})`);
    return true;
  }

  function openQuickCloseModal(overrideOdo, overrideUrl) {
    const trip = getLiveTripState();
    const meta = extractOpenTicketMeta();
    const startOdo = Number(trip.startOdo || meta.startOdo || 0);
    const gpsKm = Number(trip.gpsKm || 0);
    const estOdo = Number(overrideOdo || trip.estimatedOdo || (startOdo > 0 ? startOdo + Math.round(gpsKm) : 0));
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
    closeModal.addEventListener('click', e => { if (e.target === closeModal) closePopup(); });

    closeModal.querySelector('#qf-close-stop-only').addEventListener('click', () => {
      stopLiveTripTracking();
      closePopup();
      showToast('מעקב הנסיעה הופסק');
    });

    closeModal.querySelector('#qf-close-confirm').addEventListener('click', async () => {
      const val = closeModal.querySelector('#qf-close-odo').value.replace(/\D/g, '');
      if (!val) { showToast('הזן ק"מ סיום'); return; }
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
    if (meta.hasYesArrived) {
      handleAllSignedDetected(meta);
      return;
    }

    const listInfo = detectRequestsListTicketState();
    const tid = meta.ticketId || listInfo.ticketId || window.__SB_QF_LAST_CREATED_TICKET_ID__ || '';
    const plateVal = meta.plate || extState.selectedVehiclePlate || '';
    const routeVal = meta.route || listInfo.route || ((extState.quickOrigin && extState.quickDest) ? `${extState.quickOrigin} ◄ ${extState.quickDest}` : 'כרטיס עבודה');
    const odoVal = Number(meta.startOdo || (extState.quickOdometer || '0').replace(/\D/g, '') || 0);
    const tUrl = meta.ticketUrl || location.href;

    if (/smartbase\.digital\.idf\.il/i.test(location.hostname) &&
        window.AndroidTrip &&
        typeof window.AndroidTrip.startSignWatch === 'function') {
      const mReq = window.__SB_QF_MISSIONS_REQ__ || {};
      window.AndroidTrip.startSignWatch(JSON.stringify({
        ticketId: String(tid || ''),
        plate: String(plateVal || ''),
        route: String(routeVal || ''),
        startOdo: odoVal,
        ticketUrl: String(tUrl || ''),
        apiUrl: mReq.url || 'https://smartbase.digital.idf.il/workcard/api/mission/getMissionsByUser',
        authHeader: mReq.authHeader || '',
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
    if (allSignedNotifiedForUrl !== location.href) {
      allSignedNotifiedForUrl = location.href;
      playChime();
      if (window.AndroidTrip && typeof window.AndroidTrip.notifyAllSigned === 'function') {
        window.AndroidTrip.notifyAllSigned(meta.route || '', meta.plate || '', location.href);
      }
      showToast('✅ כולם חתמו ("כן, הגעתי")! אפשר לצאת לנסיעה!');
    }
    if (!trip.active) {
      startLiveTripTracking({ ...meta, ticketUrl: location.href });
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

  function tickWatcherAndHud() {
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

    const yesArrivedOnPage = Boolean(findYesArrivedButton());

    if ((meta.isTicketPage && !meta.isFinished && meta.hasYesArrived) || (watch.active && yesArrivedOnPage)) {
      if (watch.active || !trip.active) {
        const effMeta = meta.isTicketPage ? meta : { ...watch, ...listState };
        handleAllSignedDetected(effMeta);
      }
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

  async function runFullAutopilot() {
    if (isAutopilotRunning) return;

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
    if (extState.selectedVehiclePlate) recordVehicleUsage(extState.selectedVehiclePlate);
    if (extState.driverChoice === 'person') {
      const drvId = extState.driverPersonId === '__NEW__' ? extState.driverCustomId : extState.driverPersonId;
      if (drvId) recordPersonUsage(drvId);
    }
    if (extState.cmdChoice === 'person') {
      const cmdId = extState.cmdPersonId === '__NEW__' ? extState.cmdCustomId : extState.cmdPersonId;
      if (cmdId) recordPersonUsage(cmdId);
    }
    if (extState.dispChoice === 'person') {
      const dispId = extState.dispPersonId === '__NEW__' ? extState.dispCustomId : extState.dispPersonId;
      if (dispId) recordPersonUsage(dispId);
    }

    isAutopilotRunning = true;
    window.__SB_QF_AUTOPILOT_TRACE__ = [];
    closeDrawer();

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
        if (!ok2 && !(await waitForCondition(() => {
          return detectCurrentPageStep() === 3 || hasVisibleText('שמרנו את המשימה שלך');
        }, 6000, 200))) {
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
      }
    } catch (err) {
      apTrace('catch:' + String((err && err.message) || err).slice(0, 60));
      showToast('שגיאה במילוי: ' + String((err && err.message) || err).slice(0, 80));
    } finally {
      isAutopilotRunning = false;
    }
  }

  function wireAutocomplete({ inputEl, listEl, clearEl, getItems, onSelect, onInputRaw, maxItems = 15 }) {
    if (!inputEl || !listEl) return;
    let visibleItems = [];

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

    const renderList = (openList) => {
      const raw = inputEl.value || '';
      const nq = normHeb(raw);
      const all = getItems(raw) || [];
      const ranked = all
        .map((item, idx) => ({ item, rank: scoreItem(item, nq), idx }))
        .filter(x => x.rank < 99)
        .sort((a, b) => {
          if (a.rank !== b.rank) return a.rank - b.rank;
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
    };

    let lastPickTs = 0;
    const pickIdx = (idx) => {
      const now = Date.now();
      if (now - lastPickTs < 250) return;
      const chosen = visibleItems[idx];
      if (!chosen) return;
      lastPickTs = now;
      inputEl.value = chosen.displayValue !== undefined ? chosen.displayValue : chosen.value;
      listEl.classList.remove('open');
      syncClearBtn();
      onSelect && onSelect(chosen);
    };

    listEl.addEventListener('pointerdown', e => {
      const btn = e.target.closest('[data-ac-idx]');
      if (!btn) return;
      e.preventDefault();
      pickIdx(Number(btn.getAttribute('data-ac-idx')));
    });

    listEl.addEventListener('click', e => {
      const btn = e.target.closest('[data-ac-idx]');
      if (!btn) return;
      pickIdx(Number(btn.getAttribute('data-ac-idx')));
    });

    inputEl.addEventListener('focus', () => {
      syncClearBtn();
      renderList(true);
    });

    inputEl.addEventListener('input', () => {
      syncClearBtn();
      onInputRaw && onInputRaw(inputEl.value);
      renderList(true);
    });

    inputEl.addEventListener('blur', () => {
      setTimeout(() => listEl.classList.remove('open'), 160);
    });

    if (clearEl) {
      clearEl.addEventListener('pointerdown', e => e.preventDefault());
      clearEl.addEventListener('click', () => {
        inputEl.value = '';
        syncClearBtn();
        onSelect && onSelect(null);
        inputEl.focus();
        renderList(true);
      });
    }

    syncClearBtn();
  }

  function renderStep1() {
    const sortedPurposes = getSortedTripPurposes();
    const recentPurposeSet = new Set((appData.recentPurposes || []).map(x => x && x.value).filter(Boolean));
    const topPurposes = sortedPurposes.slice(0, 3);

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
                <button id="ext-q-origin-clr" type="button" class="ac-clear" title="נקה">✕</button>
              </div>
              <div id="ext-q-origin-list" class="ac-list"></div>
            </div>
          </div>
          <div>
            <label class="sub-lbl">יעד (הקלד לחיפוש)</label>
            <div class="ac-wrap">
              <div class="ac-input-wrap">
                <input id="ext-q-dest" class="input ac-input" type="text" autocomplete="off" value="${escapeHtml(extState.quickDest)}" placeholder="למשל: כרמיאל / צ..." />
                <button id="ext-q-dest-clr" type="button" class="ac-clear" title="נקה">✕</button>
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
              <button id="ext-q-stop-clr" type="button" class="ac-clear" title="נקה">✕</button>
            </div>
            <div id="ext-q-stop-list" class="ac-list"></div>
          </div>
        </div>
      </div>

      <div class="card">
        <label class="lbl" style="margin:0;">מטרת הנסיעה (האחרונות בראש)</label>
        <div class="quick-chips">
          ${topPurposes.map(p => `
            <button type="button" data-q-purpose-chip="${escapeHtml(p)}" class="q-chip ${extState.quickPurpose === p ? 'active' : ''}">
              🕒 ${escapeHtml(p)}
            </button>
          `).join('')}
        </div>
        <select id="ext-q-purpose" class="select">
          ${sortedPurposes.map(p => {
            const label = recentPurposeSet.has(p) ? `🕒 ${p}` : p;
            return `<option value="${escapeHtml(p)}" ${extState.quickPurpose === p ? 'selected' : ''}>${escapeHtml(label)}</option>`;
          }).join('')}
        </select>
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
      clearEl: shadow.getElementById('ext-q-origin-clr'),
      getItems: () => getAllPlaceCandidates(),
      onInputRaw: v => { extState.quickOrigin = v; },
      onSelect: item => { extState.quickOrigin = item ? item.value : ''; }
    });
    wireAutocomplete({
      inputEl: shadow.getElementById('ext-q-dest'),
      listEl: shadow.getElementById('ext-q-dest-list'),
      clearEl: shadow.getElementById('ext-q-dest-clr'),
      getItems: () => getAllPlaceCandidates(),
      onInputRaw: v => { extState.quickDest = v; },
      onSelect: item => { extState.quickDest = item ? item.value : ''; }
    });
    wireAutocomplete({
      inputEl: shadow.getElementById('ext-q-stop'),
      listEl: shadow.getElementById('ext-q-stop-list'),
      clearEl: shadow.getElementById('ext-q-stop-clr'),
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
    const recentVehChips = sortedVehicles.filter(v => v.recentTs > 0).slice(0, 4);
    const sortedPeople = getSortedPeople();

    const formatVehicleDisplay = (plate) => {
      if (!plate) return '';
      const v = sortedVehicles.find(x => x.plate === plate);
      return v && v.name ? `${v.name} (${v.plate})` : plate;
    };

    const formatPersonDisplay = (personId, customId) => {
      if (personId === NEW_ID_VAL) return customId || '';
      if (!personId) return '';
      const p = sortedPeople.find(x => x.id === personId);
      return p ? `${p.name} (${p.id})` : personId;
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
      const digits = String(raw || '').replace(/\D/g, '');
      if (digits.length >= 4 && !(appData.vehicles || []).some(v => String(v.plate || '').trim() === digits)) {
        items.push({
          value: digits,
          label: `➕ שמור ובחר רכב חדש: ${digits}`,
          displayValue: digits,
          searchText: digits,
          isNewVehicle: true,
          badge: 'חדש'
        });
      }
      return items;
    };

    const buildPeopleItems = (raw) => {
      const items = sortedPeople.map(p => ({
        value: p.id,
        label: `${p.name} (${p.id})`,
        displayValue: `${p.name} (${p.id})`,
        searchText: `${p.name} ${p.id} ${p.role || ''}`,
        isRecent: p.isRecent,
        badge: p.isRecent ? formatRelativeDay(p.recentTs) : (p.role || '')
      }));
      const digits = String(raw || '').replace(/\D/g, '');
      if (digits.length === 9 && !sortedPeople.some(p => p.id === digits)) {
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

    bodyEl.innerHTML = `
      <div class="card">
        <div class="row">
          <label class="lbl" style="margin:0;">מספר הרכב</label>
          <span style="font-size:11px;font-weight:700;color:#a5b4fc;">האחרונים בראש</span>
        </div>
        ${recentVehChips.length ? `
          <div class="quick-chips">
            ${recentVehChips.map(v => `
              <button type="button" data-q-veh-chip="${escapeHtml(v.plate)}" class="q-chip ${extState.selectedVehiclePlate === v.plate ? 'active' : ''}">
                🕒 ${escapeHtml(v.name && v.name !== 'רכב' ? `${v.name} • ${v.plate}` : v.plate)} (${escapeHtml(formatRelativeDay(v.recentTs))})
              </button>
            `).join('')}
          </div>
        ` : ''}
        <div class="ac-wrap">
          <div class="ac-input-wrap">
            <input id="ext-veh-search" class="input ac-input" type="text" autocomplete="off" value="${escapeHtml(formatVehicleDisplay(extState.selectedVehiclePlate))}" placeholder="הקלד כינוי רכב או ספרות (למשל: היילקס / 530)..." />
            <button id="ext-veh-clr" type="button" class="ac-clear" title="נקה">✕</button>
          </div>
          <div id="ext-veh-list" class="ac-list"></div>
        </div>
      </div>

      <div class="card">
        <span class="lbl" style="margin:0;">נהג</span>
        <div class="grid-2">
          <button type="button" data-d-choice="me" class="pill-btn ${extState.driverChoice === 'me' ? 'active' : ''}">אני נהג</button>
          <button type="button" data-d-choice="person" class="pill-btn ${extState.driverChoice === 'person' ? 'active' : ''}">בחירת נהג</button>
        </div>
        ${extState.driverChoice === 'person' ? `
          <div class="ac-wrap">
            <div class="ac-input-wrap">
              <input id="ext-drv-search" class="input ac-input" type="text" autocomplete="off" value="${escapeHtml(formatPersonDisplay(extState.driverPersonId, extState.driverCustomId))}" placeholder="חפש לפי שם פרטי / משפחה / ת&quot;ז..." />
              <button id="ext-drv-clr" type="button" class="ac-clear" title="נקה">✕</button>
            </div>
            <div id="ext-drv-list" class="ac-list"></div>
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
            <div class="ac-input-wrap">
              <input id="ext-cmd-search" class="input ac-input" type="text" autocomplete="off" value="${escapeHtml(formatPersonDisplay(extState.cmdPersonId, extState.cmdCustomId))}" placeholder="חפש לפי שם פרטי / משפחה / ת&quot;ז..." />
              <button id="ext-cmd-clr" type="button" class="ac-clear" title="נקה">✕</button>
            </div>
            <div id="ext-cmd-list" class="ac-list"></div>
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
            <div class="ac-input-wrap">
              <input id="ext-disp-search" class="input ac-input" type="text" autocomplete="off" value="${escapeHtml(formatPersonDisplay(extState.dispPersonId, extState.dispCustomId))}" placeholder="חפש שם משלח (למשל: שי) או ת&quot;ז..." />
              <button id="ext-disp-clr" type="button" class="ac-clear" title="נקה">✕</button>
            </div>
            <div id="ext-disp-list" class="ac-list"></div>
          </div>
        ` : ''}
      </div>

      <div class="row" style="gap:8px;">
        <button id="ext-back-step1" type="button" class="sm-btn" style="min-height:52px;padding:0 16px;">→ חזור</button>
        <button id="ext-next-step2" type="button" class="run-btn" style="flex:1;">המשך לשלב 3: ק"מ וחתימה ←</button>
      </div>
    `;

    shadow.querySelectorAll('[data-q-veh-chip]').forEach(btn => {
      btn.addEventListener('click', () => {
        extState.selectedVehiclePlate = btn.getAttribute('data-q-veh-chip');
        recordVehicleUsage(extState.selectedVehiclePlate);
        render();
      });
    });

    wireAutocomplete({
      inputEl: shadow.getElementById('ext-veh-search'),
      listEl: shadow.getElementById('ext-veh-list'),
      clearEl: shadow.getElementById('ext-veh-clr'),
      getItems: buildVehicleItems,
      onInputRaw: raw => {
        const digits = String(raw || '').replace(/\D/g, '');
        if (digits.length >= 4) extState.selectedVehiclePlate = digits;
        else if (!raw.trim()) extState.selectedVehiclePlate = '';
      },
      onSelect: item => {
        if (!item) {
          extState.selectedVehiclePlate = '';
          return;
        }
        const added = ensureVehicleSaved(item.value);
        extState.selectedVehiclePlate = item.value;
        recordVehicleUsage(item.value);
        if (added || item.isNewVehicle) {
          showToast(`רכב ${item.value} נשמר ב"רכבים שמורים" ✓`);
          render();
        }
      }
    });

    shadow.querySelectorAll('[data-d-choice]').forEach(b => b.addEventListener('click', () => { extState.driverChoice = b.getAttribute('data-d-choice'); render(); }));
    shadow.querySelectorAll('[data-c-choice]').forEach(b => b.addEventListener('click', () => { extState.cmdChoice = b.getAttribute('data-c-choice'); render(); }));
    shadow.querySelectorAll('[data-disp-choice]').forEach(b => b.addEventListener('click', () => { extState.dispChoice = b.getAttribute('data-disp-choice'); render(); }));

    const wireRolePerson = (inputId, listId, clrId, idKey, customKey) => {
      const inp = shadow.getElementById(inputId);
      if (!inp) return;
      wireAutocomplete({
        inputEl: inp,
        listEl: shadow.getElementById(listId),
        clearEl: shadow.getElementById(clrId),
        getItems: buildPeopleItems,
        onInputRaw: raw => {
          const digits = String(raw || '').replace(/\D/g, '').slice(0, 9);
          if (digits.length === 9) {
            const existing = sortedPeople.find(p => p.id === digits);
            if (existing) {
              extState[idKey] = existing.id;
              extState[customKey] = '';
            } else {
              extState[idKey] = NEW_ID_VAL;
              extState[customKey] = digits;
            }
          } else if (!raw.trim()) {
            extState[idKey] = '';
            extState[customKey] = '';
          }
        },
        onSelect: item => {
          if (!item) {
            extState[idKey] = '';
            extState[customKey] = '';
            return;
          }
          if (item.value === NEW_ID_VAL) {
            extState[idKey] = NEW_ID_VAL;
            extState[customKey] = item.customId || '';
          } else {
            extState[idKey] = item.value;
            extState[customKey] = '';
            recordPersonUsage(item.value);
          }
        }
      });
    };

    wireRolePerson('ext-drv-search', 'ext-drv-list', 'ext-drv-clr', 'driverPersonId', 'driverCustomId');
    wireRolePerson('ext-cmd-search', 'ext-cmd-list', 'ext-cmd-clr', 'cmdPersonId', 'cmdCustomId');
    wireRolePerson('ext-disp-search', 'ext-disp-list', 'ext-disp-clr', 'dispPersonId', 'dispCustomId');

    shadow.getElementById('ext-back-step1').addEventListener('click', () => { extState.step = 1; render(); });
    shadow.getElementById('ext-next-step2').addEventListener('click', () => {
      if (extState.selectedVehiclePlate && extState.selectedVehiclePlate.replace(/\D/g, '').length >= 4) {
        recordVehicleUsage(extState.selectedVehiclePlate);
      }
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
      return found ? `${found.name} (${id})` : id;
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

    shadow.getElementById('ext-back-step2').addEventListener('click', () => { extState.step = 2; render(); });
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
          : (findYesArrivedButton() ? '✅ זוהה "כן, הגעתי" — כולם חתמו!' : 'כבוי');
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
      : (watch.active ? `⏳ פעיל — מרענן את הדף בעוד ${signWatchCountdown} שניות` : (findYesArrivedButton() ? '✅ זוהה "כן, הגעתי" — כולם חתמו!' : 'כבוי'));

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
          <input id="mgmt-my-id" class="input" type="text" inputmode="numeric" maxlength="9" value="${escapeHtml(appData.myId)}" placeholder="9 ספרות" />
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
        <input id="new-route-name" class="input" type="text" placeholder="שם מסלול (אופציונלי — נוצר אוטומטית)" />
        <div class="grid-3">
          <input id="new-route-origin" class="input" type="text" placeholder="מוצא" />
          <input id="new-route-stop" class="input" type="text" placeholder="עצירה" />
          <input id="new-route-dest" class="input" type="text" placeholder="יעד" />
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
          <input id="new-veh-name" class="input" type="text" placeholder="כינוי (היילקס)" />
          <input id="new-veh-plate" class="input" type="text" placeholder="מס' צ' / רישוי" />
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
          <input id="new-person-name" class="input" type="text" placeholder="שם (דני משלח)" />
          <input id="new-person-id" class="input" type="text" inputmode="numeric" maxlength="9" placeholder="תעודת זהות" />
        </div>
        <button id="btn-add-person" type="button" class="dark-btn">+ הוסף אדם</button>
        ${appData.people.map((p, idx) => `
          <div class="list-row">
            <span class="truncate">${escapeHtml(p.name)} — ${escapeHtml(p.id)}</span>
            <button type="button" class="del-btn" data-del-person="${idx}">מחק</button>
          </div>
        `).join('')}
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
      appData.people.push({ name, id, role: 'צוות' });
      extState.dispPersonId = id;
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
          cls: String(el.className || '').slice(0, 60),
          lbl: getAccessibleLabel(el).slice(0, 50),
          txt: (el.value || el.textContent || '').trim().slice(0, 35)
        }));
      const report = JSON.stringify({ v: SCRIPT_VERSION, url: location.href, step: detectCurrentPageStep(), els }, null, 2);
      await copyToClipboard(report, 'העתק דוח אבחון:');
      showToast('דוח אבחון הדף הועתק ללוח ✓');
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
        .map(b => b.textContent.trim().slice(0, 40));
      const diag = JSON.stringify({
        v: SCRIPT_VERSION,
        url: sanitizeUrlForLog(location.href) + (location.hash || ''),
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
      }, null, 2);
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
    fab.style.display = isLoginScreen ? 'none' : 'inline-flex';
    learnNamesFromSmartBaseState();
    scrapeOpenTicketNamesAndOdometer();
  }

  applyTheme();
  syncSandboxBanner();
  syncFabVisibility();
  tickWatcherAndHud();
  window.addEventListener('hashchange', () => setTimeout(() => { syncFabVisibility(); tickWatcherAndHud(); }, 250));
  setInterval(syncFabVisibility, 1200);
  setInterval(tickWatcherAndHud, 1000);

  fab.addEventListener('click', () => openDrawer(true));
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
      extState.step = Number(btn.getAttribute('data-step'));
      render();
    });
  });
})();
