#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const REPO_ROOT = path.resolve(__dirname, '..');
const USERSCRIPT_PATH = path.join(REPO_ROOT, 'smartbase-quickfill.user.js');

// ---------------------------------------------------------------------------
// Minimal DOM mock supporting querySelectorAll, closest, compareDocumentPosition,
// events, React fiber props, and bounding rects for offline unit testing.
// ---------------------------------------------------------------------------
class MockElement {
  constructor(tag, attrs = {}, text = '') {
    this.nodeType = 1;
    this.tagName = String(tag || 'DIV').toUpperCase();
    this.attrs = {};
    for (const [k, v] of Object.entries(attrs || {})) {
      this.attrs[k.toLowerCase()] = String(v);
    }
    this.id = this.attrs.id || '';
    this.className = this.attrs.class || '';
    this.type = this.attrs.type || '';
    this.value = this.attrs.value || '';
    this.disabled = Boolean(attrs && attrs.disabled);
    this.readOnly = Boolean(attrs && attrs.readOnly);
    this.style = { display: '', visibility: '', opacity: '1', outline: '', backgroundColor: '' };
    this.children = [];
    this.parentElement = null;
    this._text = text;
    this._listeners = {};
    this._rect = { left: 20, right: 320, top: 20, bottom: 120, width: 300, height: 100 };
    this._events = [];
  }

  appendChild(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  get textContent() {
    if (this.children.length === 0) return this._text;
    return [this._text, ...this.children.map(c => c.textContent)].filter(Boolean).join(' ');
  }

  set textContent(v) {
    this._text = String(v || '');
    this.children = [];
  }

  get innerText() {
    return this.textContent;
  }

  get previousElementSibling() {
    if (!this.parentElement) return null;
    const idx = this.parentElement.children.indexOf(this);
    return idx > 0 ? this.parentElement.children[idx - 1] : null;
  }

  getAttribute(k) {
    const key = String(k || '').toLowerCase();
    if (key === 'id') return this.id || null;
    if (key === 'class') return this.className || null;
    if (key === 'type') return this.type || null;
    return Object.prototype.hasOwnProperty.call(this.attrs, key) ? this.attrs[key] : null;
  }

  getBoundingClientRect() {
    return this._rect;
  }

  focus() {}

  addEventListener(type, fn) {
    if (!this._listeners[type]) this._listeners[type] = [];
    this._listeners[type].push(fn);
  }

  dispatchEvent(evt) {
    this._events.push(evt.type);
    const fns = this._listeners[evt.type] || [];
    for (const fn of fns) fn(evt);
    return true;
  }

  matchesSimple(sel) {
    sel = sel.trim();
    if (!sel) return false;
    if (sel === '*') return true;

    // Handle :not(...)
    let rest = sel;
    const notMatches = [];
    rest = rest.replace(/:not\(([^)]+)\)/g, (_, inner) => {
      notMatches.push(inner.trim());
      return '';
    });
    for (const n of notMatches) {
      if (this.matchesSimple(n)) return false;
    }

    // Handle #id
    const idMatch = rest.match(/#([a-zA-Z0-9_-]+)/);
    if (idMatch) {
      if (this.id !== idMatch[1]) return false;
      rest = rest.replace(idMatch[0], '');
    }

    // Handle [attr="val"] or [attr]
    const attrRegex = /\[([^=\]]+)(?:="([^"]*)")?\]/g;
    let m;
    while ((m = attrRegex.exec(rest)) !== null) {
      const aVal = this.getAttribute(m[1].trim());
      if (m[2] !== undefined) {
        if (aVal !== m[2]) return false;
      } else {
        if (aVal === null) return false;
      }
    }
    rest = rest.replace(attrRegex, '');

    // Handle .class
    const clsRegex = /\.([a-zA-Z0-9_-]+)/g;
    while ((m = clsRegex.exec(rest)) !== null) {
      const clsList = String(this.className || '').split(/\s+/);
      if (!clsList.includes(m[1])) return false;
    }
    rest = rest.replace(clsRegex, '').trim();

    if (rest && this.tagName.toLowerCase() !== rest.toLowerCase()) return false;
    return true;
  }

  matches(selectorList) {
    return selectorList.split(',').some(part => this.matchesSimple(part));
  }

  closest(selectorList) {
    let cur = this;
    while (cur) {
      if (cur.matches(selectorList)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelectorAll(selectorList) {
    const out = [];
    const walk = (node) => {
      for (const ch of node.children) {
        if (ch.matches(selectorList)) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selectorList) {
    return this.querySelectorAll(selectorList)[0] || null;
  }

  compareDocumentPosition(other) {
    const order = [];
    let root = this;
    while (root.parentElement) root = root.parentElement;
    const walk = (n) => {
      order.push(n);
      for (const c of n.children) walk(c);
    };
    walk(root);
    const a = order.indexOf(this);
    const b = order.indexOf(other);
    if (a !== -1 && b !== -1 && a < b) return 4;
    return 0;
  }
}

function createHarness() {
  const src = fs.readFileSync(USERSCRIPT_PATH, 'utf8');

  const extractSlice = (startMarker, endMarker) => {
    const s = src.indexOf(startMarker);
    const e = src.indexOf(endMarker, s);
    assert(s !== -1 && e !== -1, `Could not locate slice: ${startMarker} .. ${endMarker}`);
    return src.slice(s, e);
  };

  const peopleCoreSlice = extractSlice('  const OFFICIAL_ROLE_DEFS =', '  // Exact visibility check tuned for React MUI v5');
  const registerSlice = extractSlice('  function registerPersonIdForAutoName(', '  // 4. Shadow DOM UI');
  const fillStep2Slice = extractSlice('  async function triggerReactButtonByExactText(', '  async function executeStep2OnPage(');
  const helperNormSlice = extractSlice('  function normHeb(', '  function resolveStationName(');
  const sortedPeopleSlice = extractSlice('  function getSortedPeople(', '  function autoSaveRouteIfNew(');

  const rootDoc = new MockElement('BODY');
  const document = {
    body: rootDoc,
    documentElement: rootDoc,
    querySelectorAll: sel => rootDoc.querySelectorAll(sel),
    querySelector: sel => rootDoc.querySelector(sel),
    getElementById: id => rootDoc.querySelector(`#${id}`)
  };

  const toasts = [];
  const traces = [];
  let saveCalls = 0;
  let mockMissionCtx = null;
  let mockSwipperCtx = null;

  const appData = {
    myId: '900000001',
    people: [],
    recentPeople: [],
    pendingNameLookup: {},
    customSelectors: {},
    lastOdometers: {}
  };

  const windowObj = {
    innerWidth: 390,
    innerHeight: 844,
    getComputedStyle: (el) => ({
      display: el.style.display || 'block',
      visibility: el.style.visibility || 'visible',
      opacity: el.style.opacity !== '' ? el.style.opacity : '1',
      overflowY: 'visible',
      overflow: 'visible',
      position: 'static'
    }),
    HTMLInputElement: { prototype: {} },
    HTMLTextAreaElement: { prototype: {} }
  };

  const sandbox = {
    window: windowObj,
    document,
    appData,
    CSS: { escape: s => String(s) },
    Event: class MockEvent { constructor(type, opts) { this.type = type; this.bubbles = Boolean(opts && opts.bubbles); } },
    InputEvent: class MockInputEvent { constructor(type, opts) { this.type = type; this.bubbles = Boolean(opts && opts.bubbles); } },
    FocusEvent: class MockFocusEvent { constructor(type, opts) { this.type = type; this.bubbles = Boolean(opts && opts.bubbles); } },
    Date,
    Math,
    Number,
    String,
    Array,
    Object,
    Set,
    Map,
    RegExp,
    Boolean,
    Promise,
    setTimeout,
    clearTimeout,
    saveData: () => { saveCalls += 1; },
    showToast: (msg) => { toasts.push(String(msg)); },
    apTrace: (msg) => { traces.push(String(msg)); },
    highlightPageEl: () => {},
    recordVehicleUsage: () => {},
    findMissionContext: () => mockMissionCtx,
    findSwipperContext: () => mockSwipperCtx,
    getReactFiber: (el) => el && el.__reactFiber$test || null,
    safeReactClick: (el) => { el && el.dispatchEvent({ type: 'click' }); return true; },
    isVisible: (el) => {
      if (!el || el.nodeType !== 1 || el.closest('#sb-qf-host')) return false;
      let cur = el;
      while (cur) {
        if (cur.style && (cur.style.display === 'none' || cur.style.visibility === 'hidden')) return false;
        if (cur.getAttribute('hidden') !== null || cur.getAttribute('aria-hidden') === 'true') return false;
        cur = cur.parentElement;
      }
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1;
    },
    isDisplayedInDom: (el) => {
      if (!el || el.nodeType !== 1 || el.closest('#sb-qf-host')) return false;
      let cur = el;
      while (cur) {
        if (cur.style && (cur.style.display === 'none' || cur.style.visibility === 'hidden')) return false;
        cur = cur.parentElement;
      }
      return true;
    },
    getAccessibleLabel: (el) => {
      const parts = [];
      for (const a of ['aria-label', 'placeholder', 'name', 'id']) {
        const v = el.getAttribute(a);
        if (v) parts.push(v);
      }
      if (el.id) {
        const lbl = document.querySelector(`label[for="${el.id}"]`);
        if (lbl) parts.push(lbl.textContent);
      }
      return parts.join(' ').trim();
    },
    setNativeInputValue: (el, val) => {
      el.value = String(val);
      el.dispatchEvent(new sandbox.InputEvent('input', { bubbles: true }));
      el.dispatchEvent(new sandbox.Event('change', { bubbles: true }));
      return true;
    },
    location: { hash: '', href: 'https://smartbase.digital.idf.il/' },
    waitForCondition: (predicateFn, timeoutMs = 3500, intervalMs = 20) => {
      return new Promise(resolve => {
        const start = Date.now();
        const tick = () => {
          const res = predicateFn();
          if (res) { resolve(res); return; }
          if (Date.now() - start >= timeoutMs) { resolve(null); return; }
          setTimeout(tick, Math.min(intervalMs, 20));
        };
        tick();
      });
    }
  };

  vm.runInNewContext(
    `
    ${helperNormSlice}
    ${sortedPeopleSlice}
    ${peopleCoreSlice}
    ${registerSlice}
    ${fillStep2Slice}
    this.exports = {
      OFFICIAL_ROLE_DEFS,
      maskIdNumber,
      maskIdsInDiagText,
      normalizeTeamRole,
      sanitizeResolvedPersonName,
      isPlaceholderPersonName,
      isValidResolvedPersonName,
      extractOfficialIdFromObj,
      upsertSavedPersonFullName,
      findOfficialRoleCard,
      findOfficialIdInput,
      inspectStep2OfficialFields,
      extractResolvedNameFromRoleCard,
      extractStep2ResolvedOfficialsFromDom,
      extractOpenTicketCrewNamesByRole,
      resolveOfficialNameNow,
      learnNamesFromSmartBaseState,
      registerPersonIdForAutoName,
      clearPendingNameLookupForRole,
      scrapeOpenTicketNamesAndOdometer,
      fillOfficialIdByFactorType,
      fillAndVerifyOfficialRole,
      getSortedPeople,
      normHeb
    };
    `,
    sandbox
  );

  return {
    api: sandbox.exports,
    rootDoc,
    location: sandbox.location,
    appData,
    toasts,
    traces,
    getSaveCalls: () => saveCalls,
    setMissionCtx: (ctx) => { mockMissionCtx = ctx; },
    setSwipperCtx: (ctx) => { mockSwipperCtx = ctx; },
    resetDoc: () => { rootDoc.children = []; rootDoc._text = ''; }
  };
}

function buildStep2RoleCards(rootDoc, opts = {}) {
  const section = new MockElement('SECTION', { id: 'step-2' });
  section._rect = { left: 0, right: 390, top: 0, bottom: 820, width: 390, height: 820 };

  // Driver card (no legacy name="id" id="1"!)
  const drvCard = new MockElement('DIV', { class: 'role-card driver-card' });
  drvCard._rect = { left: 10, right: 380, top: 20, bottom: 200, width: 370, height: 180 };
  drvCard.appendChild(new MockElement('H3', {}, 'בחירת נהג'));
  const drvBtnRow = new MockElement('DIV', { class: 'btn-row' });
  drvBtnRow.appendChild(new MockElement('BUTTON', {}, 'אני נהג'));
  drvBtnRow.appendChild(new MockElement('BUTTON', {}, 'בחירת נהג'));
  drvCard.appendChild(drvBtnRow);
  const drvInput = new MockElement('INPUT', {
    type: 'text',
    'aria-label': 'תעודת זהות נהג',
    placeholder: 'הזן 9 ספרות'
  });
  if (opts.hideDriverInputInitially) drvInput.style.display = 'none';
  drvCard.appendChild(drvInput);
  const drvResolved = new MockElement('P', { id: 'driver-resolved-name' }, '');
  drvResolved.style.display = 'none';
  drvCard.appendChild(drvResolved);

  // Mission Commander card
  const cmdCard = new MockElement('DIV', { class: 'role-card cmd-card' });
  cmdCard._rect = { left: 10, right: 380, top: 220, bottom: 400, width: 370, height: 180 };
  cmdCard.appendChild(new MockElement('H3', {}, 'בחירת מפקד משימה'));
  const cmdBtnRow = new MockElement('DIV', { class: 'btn-row' });
  cmdBtnRow.appendChild(new MockElement('BUTTON', {}, 'אני מפקד משימה'));
  cmdBtnRow.appendChild(new MockElement('BUTTON', {}, 'בחירת מפקד משימה'));
  cmdCard.appendChild(cmdBtnRow);
  const cmdInput = new MockElement('INPUT', {
    type: 'text',
    placeholder: 'תעודת זהות מפקד משימה'
  });
  cmdCard.appendChild(cmdInput);
  const cmdResolved = new MockElement('P', { class: 'MuiFormHelperText-root' }, '');
  cmdResolved.style.display = 'none';
  cmdCard.appendChild(cmdResolved);

  // Dispatcher card (includes a phone input FIRST to test phone exclusion!)
  const dispCard = new MockElement('DIV', { class: 'role-card disp-card' });
  dispCard._rect = { left: 10, right: 380, top: 420, bottom: 640, width: 370, height: 220 };
  dispCard.appendChild(new MockElement('H3', {}, 'בחירת מפקד משלח'));
  const dispPhoneInput = new MockElement('INPUT', {
    type: 'text',
    name: 'phone',
    inputmode: 'tel',
    placeholder: "מס' נייד"
  });
  dispCard.appendChild(dispPhoneInput);
  const dispInput = new MockElement('INPUT', {
    type: 'text',
    inputmode: 'numeric',
    placeholder: 'תעודת זהות'
  });
  dispCard.appendChild(dispInput);
  const dispResolved = new MockElement('SPAN', { class: 'MuiChip-label' }, '');
  dispResolved.style.display = 'none';
  dispCard.appendChild(dispResolved);

  section.appendChild(drvCard);
  section.appendChild(cmdCard);
  section.appendChild(dispCard);
  rootDoc.appendChild(section);

  return { drvCard, drvInput, drvResolved, cmdCard, cmdInput, cmdResolved, dispCard, dispInput, dispPhoneInput, dispResolved };
}

const plain = v => JSON.parse(JSON.stringify(v));

async function runTests() {
  // -------------------------------------------------------------------------
  // Test 1: Role-card locator (no hardcoded id="1|2|3"), phone exclusion,
  //         disambiguation between מפקד משימה and מפקד משלח, delayed render >1.8s
  // -------------------------------------------------------------------------
  {
    const h = createHarness();
    const ui = buildStep2RoleCards(h.rootDoc, { hideDriverInputInitially: true });

    // Commander card must NOT confuse מפקד משימה with מפקד משלח
    assert.strictEqual(h.api.findOfficialRoleCard(3), ui.cmdCard, 'Commander card matched');
    assert.strictEqual(h.api.findOfficialRoleCard(2), ui.dispCard, 'Dispatcher card matched');
    assert.strictEqual(h.api.findOfficialIdInput(3), ui.cmdInput, 'Commander input matched');
    // Dispatcher input must skip phone input even though phone input comes first!
    assert.strictEqual(h.api.findOfficialIdInput(2), ui.dispInput, 'Dispatcher ID input matched (not phone input)');

    // Driver input appears after a delay (simulates slow React mount after clicking בחירת נהג)
    let fiberCalledWith = null;
    ui.drvInput.__reactFiber$test = {
      memoizedProps: {
        onInputChange: async (_evt, val, reason) => {
          fiberCalledWith = { val, reason };
          ui.drvInput.value = val;
        }
      },
      return: null
    };
    setTimeout(() => { ui.drvInput.style.display = 'block'; }, 120);
    const filledDrv = await h.api.fillOfficialIdByFactorType(1, '311222333', 6000);
    assert.strictEqual(filledDrv, true, 'Driver input found after async reveal');
    assert.strictEqual(fiberCalledWith.val, '311222333', 'React fiber onInputChange used');

    // Fallback to native setter + input/blur when no fiber onInputChange exists
    const filledDisp = await h.api.fillOfficialIdByFactorType(2, '322333444', 6000);
    assert.strictEqual(filledDisp, true, 'Dispatcher input filled via fallback');
    assert.strictEqual(ui.dispInput.value, '322333444');
    assert(ui.dispInput._events.includes('input'), 'Fallback dispatched input event');
    assert(ui.dispInput._events.includes('blur'), 'Fallback dispatched blur event');
    assert.strictEqual(ui.dispPhoneInput.value, '', 'Phone input untouched');

    console.log('PASS: Test 1 - Role-card locator, phone exclusion, async wait, fiber + native fallback');
  }

  // -------------------------------------------------------------------------
  // Test 2: Strict owner steering — auto-learn saves ONLY { id, name, role }
  //         under driver / mission commander / dispatcher; NO phone, NO extra fields
  // -------------------------------------------------------------------------
  {
    const h = createHarness();
    h.setMissionCtx({
      officials: {
        1: { id: '201111222', firstName: 'דוד', lastName: 'כהן', phone: '0501234567', rank: 'סמ"ר', unit: 'אוגדה' },
        2: { id: '202222333', firstName: 'שי', lastName: 'לוי', mobile: '0529876543', extra: true },
        3: { id: '203333444', displayName: 'נועה מזרחי', phoneNumber: '0541112222' },
        4: { id: '204444555', firstName: 'לילה', lastName: 'מפקד', phone: '0500000000' } // non-team role -> ignored
      }
    });

    h.api.learnNamesFromSmartBaseState();

    assert.strictEqual(h.appData.people.length, 3, 'Only driver, commander, dispatcher saved (factor 4 ignored)');
    for (const p of h.appData.people) {
      assert.deepStrictEqual(
        Object.keys(p).sort(),
        ['id', 'name', 'role'],
        'Auto-learned entry must have ONLY id, name, role (no phone, no needsName, no extra fields)'
      );
      assert.strictEqual(p.phone, undefined);
      assert.strictEqual(p.needsName, undefined);
    }

    const byId = Object.fromEntries(h.appData.people.map(p => [p.id, plain(p)]));
    assert.deepStrictEqual(byId['201111222'], { id: '201111222', name: 'דוד כהן', role: 'נהג' });
    assert.deepStrictEqual(byId['202222333'], { id: '202222333', name: 'שי לוי', role: 'מפקד משלח' });
    assert.deepStrictEqual(byId['203333444'], { id: '203333444', name: 'נועה מזרחי', role: 'מפקד משימה' });

    // Never overwrite a saved real name with empty or placeholder!
    h.api.upsertSavedPersonFullName('201111222', '', 'נהג');
    h.api.upsertSavedPersonFullName('201111222', 'ממתין לשם', 'נהג');
    h.api.upsertSavedPersonFullName('201111222', 'נהג (1222)', 'נהג');
    assert.strictEqual(h.appData.people.find(p => p.id === '201111222').name, 'דוד כהן', 'Real name never overwritten');

    console.log('PASS: Test 2 - Strict { id, name, role } schema (no phone, no extra fields, no overwrite)');
  }

  // -------------------------------------------------------------------------
  // Test 3: Step 2 DOM fallback & Open Ticket ("צוות משימה") fallback
  //         when missionCtx.officials no longer carries resolved names
  // -------------------------------------------------------------------------
  {
    const h = createHarness();
    const ui = buildStep2RoleCards(h.rootDoc);

    // No missionCtx at all! SmartBase resolves names only in Step 2 DOM
    h.setMissionCtx(null);
    ui.drvInput.addEventListener('input', () => {
      if (ui.drvInput.value === '211111111') {
        setTimeout(() => {
          ui.drvResolved.textContent = '✓ זוהה ב-SmartBase: יואב כהן (211111111)';
          ui.drvResolved.style.display = 'block';
        }, 40);
      }
    });

    const drvRes = await h.api.fillAndVerifyOfficialRole(1, '211111111', 500);
    assert.strictEqual(drvRes.filled, true);
    assert.strictEqual(drvRes.resolved, true);
    const savedDrv = h.appData.people.find(p => p.id === '211111111');
    assert.deepStrictEqual(plain(savedDrv), { id: '211111111', name: 'יואב כהן', role: 'נהג' });
    assert.deepStrictEqual(Object.keys(savedDrv).sort(), ['id', 'name', 'role']);

    // Now test Open Ticket "צוות משימה" fallback for a pending dispatcher ID
    h.resetDoc();
    h.api.registerPersonIdForAutoName('222222222', 'disp', 'מפקד משלח');
    // Must NOT insert a 'ממתין לשם' placeholder into appData.people!
    assert.strictEqual(h.appData.people.some(p => p.id === '222222222'), false, 'No placeholder pushed before resolution');

    const ticketWrap = new MockElement('DIV');
    ticketWrap.appendChild(new MockElement('H2', {}, 'צוות משימה'));
    const crewRow = new MockElement('DIV');
    crewRow.appendChild(new MockElement('DIV', {}, 'רועי אברהם'));
    crewRow.appendChild(new MockElement('DIV', {}, 'מפקד משלח'));
    crewRow.appendChild(new MockElement('A', { href: 'tel:0509998888' }, '📞'));
    ticketWrap.appendChild(crewRow);
    h.rootDoc.appendChild(ticketWrap);

    h.api.learnNamesFromSmartBaseState();
    const savedDisp = h.appData.people.find(p => p.id === '222222222');
    assert.deepStrictEqual(plain(savedDisp), { id: '222222222', name: 'רועי אברהם', role: 'מפקד משלח' });
    assert.deepStrictEqual(Object.keys(savedDisp).sort(), ['id', 'name', 'role']);
    assert.strictEqual(h.appData.pendingNameLookup.disp, undefined, 'pendingNameLookup cleaned after learn');

    console.log('PASS: Test 3 - Step 2 DOM fallback and open ticket crew section fallback');
  }

  // -------------------------------------------------------------------------
  // Test 4: Unknown ID produces Hebrew toast, no crash, no placeholder pollution,
  //         and continues to resolve subsequent roles (Acceptance check c)
  // -------------------------------------------------------------------------
  {
    const h = createHarness();
    const ui = buildStep2RoleCards(h.rootDoc);

    // Commander ID unknown (never resolves), Dispatcher ID known (resolves in DOM)
    ui.dispInput.addEventListener('input', () => {
      if (ui.dispInput.value === '233333333') {
        ui.dispResolved.textContent = 'תמר שפירא';
        ui.dispResolved.style.display = 'block';
      }
    });

    const badRes = await h.api.fillAndVerifyOfficialRole(3, '299999999', 120);
    assert.strictEqual(badRes.filled, true);
    assert.strictEqual(badRes.resolved, false);
    assert(h.toasts.some(t => String(t).includes('SmartBase לא החזיר שם')), 'Unknown ID showed Hebrew failure toast');
    assert.strictEqual(h.appData.people.some(p => p.id === '299999999'), false, 'Unknown ID not polluted into people list');

    // Continues to dispatcher cleanly
    const goodRes = await h.api.fillAndVerifyOfficialRole(2, '233333333', 300);
    assert.strictEqual(goodRes.resolved, true);
    assert.deepStrictEqual(
      plain(h.appData.people.find(p => p.id === '233333333')),
      { id: '233333333', name: 'תמר שפירא', role: 'מפקד משלח' }
    );

    console.log('PASS: Test 4 - Unknown ID toast, no crash, no placeholder, continues other roles');
  }

  // -------------------------------------------------------------------------
  // Test 5: Legacy localStorage backward compatibility
  // -------------------------------------------------------------------------
  {
    const h = createHarness();
    // Simulate older v3.5.0 localStorage entries
    h.appData.people.push(
      { name: 'ממתין לשם', id: '244444444', role: 'נהג', needsName: true },
      { name: 'אלון דוד', id: '255555555', role: 'צוות', phone: '0501112222', needsName: false }
    );

    h.setMissionCtx({
      officials: {
        1: { id: '244444444', firstName: 'עידן', lastName: 'ביטון', phone: '0505555555' },
        3: { id: '255555555', firstName: 'שם אחר', lastName: 'לא לדרוס' }
      }
    });

    h.api.learnNamesFromSmartBaseState();

    const p1 = h.appData.people.find(p => p.id === '244444444');
    const p2 = h.appData.people.find(p => p.id === '255555555');
    assert.deepStrictEqual(plain(p1), { id: '244444444', name: 'עידן ביטון', role: 'נהג' }, 'Legacy placeholder upgraded cleanly');
    assert.deepStrictEqual(
      plain(p2),
      { name: 'אלון דוד', id: '255555555', role: 'צוות', phone: '0501112222', needsName: false },
      'C5: Existing manually added entry preserves role and extra fields without overwriting or stripping'
    );

    // C5: Missing role on existing entry IS filled without stripping other fields
    h.appData.people.push({ id: '255555666', name: 'דן מור', role: '', note: 'ידני' });
    h.api.upsertSavedPersonFullName('255555666', 'שם אחר', 'נהג');
    assert.deepStrictEqual(
      plain(h.appData.people.find(p => p.id === '255555666')),
      { id: '255555666', name: 'דן מור', role: 'נהג', note: 'ידני' },
      'C5: Missing role filled while preserving existing real name and custom fields'
    );

    console.log('PASS: Test 5 - Legacy localStorage backward compatibility & C5 preserve manual entries');
  }

  // -------------------------------------------------------------------------
  // Test 6: Masking & zero full-ID leaks in traces, toasts, and DOM inspection
  //         (Acceptance check d)
  // -------------------------------------------------------------------------
  {
    const h = createHarness();
    const ui = buildStep2RoleCards(h.rootDoc);
    ui.drvInput.value = '266666789';

    assert.strictEqual(h.api.maskIdNumber('266666789'), '******789', 'Masks all but last 3 digits');
    assert.strictEqual(h.api.maskIdNumber('123'), '***', 'Short inputs masked safely');

    const inspection = h.api.inspectStep2OfficialFields();
    const serialized = JSON.stringify(inspection);
    assert(!serialized.includes('266666789'), 'Inspection report never leaks full 9-digit ID');
    assert(serialized.includes('******789'), 'Inspection report shows masked last 3 digits');

    // Verify traces & toasts never leak full 9-digit IDs
    await h.api.fillAndVerifyOfficialRole(3, '277777890', 80);
    for (const msg of [...h.traces, ...h.toasts]) {
      assert(!/\b\d{9}\b/.test(msg), `Full 9-digit ID leaked in log/toast: ${msg}`);
    }
    assert(h.traces.some(t => t.includes('******890')), 'Trace records masked ID');

    console.log('PASS: Test 6 - Full ID numbers masked (all but last 3 digits) in logs, traces, inspection');
  }

  // -------------------------------------------------------------------------
  // Test 7: Autocomplete search by part of name OR part/full ID (Acceptance check b)
  // -------------------------------------------------------------------------
  {
    const h = createHarness();
    h.api.upsertSavedPersonFullName('288888123', 'מאיה שפירא', 'נהג');
    h.api.upsertSavedPersonFullName('288888456', 'גיל ברק', 'מפקד משלח');

    const scoreMatch = (person, query) => {
      const nq = h.api.normHeb(query);
      const fields = [
        `${person.name} (${person.id})`,
        person.id,
        `${person.name} ${person.id} ${person.role}`
      ].map(h.api.normHeb);
      return fields.some(f => f.includes(nq));
    };

    const sorted = h.api.getSortedPeople();
    assert.strictEqual(sorted.filter(p => scoreMatch(p, 'מאיה')).length, 1, 'Matches first name');
    assert.strictEqual(sorted.filter(p => scoreMatch(p, 'שפי')).length, 1, 'Matches partial last name');
    assert.strictEqual(sorted.filter(p => scoreMatch(p, '123')).length, 1, 'Matches partial ID');
    assert.strictEqual(sorted.filter(p => scoreMatch(p, '288888123')).length, 1, 'Matches full ID');
    assert.strictEqual(sorted.filter(p => scoreMatch(p, 'ברק'))[0].role, 'מפקד משלח', 'Matches dispatcher by last name');

    console.log('PASS: Test 7 - Role search box matching by partial name or ID');
  }

  // -------------------------------------------------------------------------
  // Test 8 (C1): pendingNameLookup cleared on failure/timeout, ID change, and ticket change
  // -------------------------------------------------------------------------
  {
    const h = createHarness();
    const ui = buildStep2RoleCards(h.rootDoc);

    // 8a: Timeout/failure clears pendingNameLookup
    const resFail = await h.api.fillAndVerifyOfficialRole(1, '299999001', 60);
    assert.strictEqual(resFail.resolved, false);
    assert.strictEqual(h.appData.pendingNameLookup.driver, undefined, 'C1: pendingNameLookup cleared on timeout');

    // 8b: Name only binds to the ID currently in that field; changed ID clears stale pending lookup
    h.api.registerPersonIdForAutoName('299999002', 'driver', 'נהג');
    ui.drvInput.value = '299999003';
    ui.drvResolved.textContent = '✓ זוהה ב-SmartBase: איתי כהן';
    ui.drvResolved.style.display = 'block';
    assert.strictEqual(h.api.resolveOfficialNameNow(1, '299999002'), '', 'C1: Must not bind name when field holds different ID');
    const domOfficials = h.api.extractStep2ResolvedOfficialsFromDom();
    assert.strictEqual(h.appData.pendingNameLookup.driver, undefined, 'C1: Stale pendingNameLookup cleared when field ID differs');
    assert.strictEqual(domOfficials.some(o => o.id === '299999002'), false, 'C1: Old ID not bound to new field name');
    assert.strictEqual(domOfficials.some(o => o.id === '299999003' && o.name === 'איתי כהן'), true);

    // 8c: Ticket change clears stale pendingNameLookup
    h.resetDoc();
    h.location.hash = '#/task/1001';
    h.api.registerPersonIdForAutoName('299999004', 'disp', 'מפקד משלח');
    assert.strictEqual(h.appData.pendingNameLookup.disp, '299999004');

    // Navigate to a different ticket (#/task/1002)
    h.location.hash = '#/task/1002';
    const ticketWrap = new MockElement('DIV');
    ticketWrap.appendChild(new MockElement('H2', {}, 'צוות משימה'));
    const crewRow = new MockElement('DIV');
    crewRow.appendChild(new MockElement('DIV', {}, 'אורן שמש'));
    crewRow.appendChild(new MockElement('DIV', {}, 'מפקד משלח'));
    ticketWrap.appendChild(crewRow);
    h.rootDoc.appendChild(ticketWrap);

    h.api.learnNamesFromSmartBaseState();
    assert.strictEqual(h.appData.pendingNameLookup.disp, undefined, 'C1: pendingNameLookup cleared on ticket change');
    assert.strictEqual(h.appData.people.some(p => p.id === '299999004'), false, 'C1: Name from ticket 1002 not bound to pending ID from ticket 1001');

    console.log('PASS: Test 8 - C1 pendingNameLookup cleared on failure/timeout, ID change, and ticket change');
  }

  // -------------------------------------------------------------------------
  // Test 9 (C2): Whole-word invalid phrase anchoring (האני, ראני accepted) + MUI helper/error exclusion
  // -------------------------------------------------------------------------
  {
    const h = createHarness();
    assert.strictEqual(h.api.isValidResolvedPersonName('האני כהן'), true, 'C2: האני must be accepted');
    assert.strictEqual(h.api.isValidResolvedPersonName('ראני חאג'), true, 'C2: ראני must be accepted');
    assert.strictEqual(h.api.isValidResolvedPersonName('אני נהג'), false, 'C2: standalone אני rejected');
    assert.strictEqual(h.api.isValidResolvedPersonName('בחירת נהג'), false, 'C2: בחירת rejected');
    assert.strictEqual(h.api.isValidResolvedPersonName('שדה חובה'), false, 'C2: שדה חובה rejected');

    // Exclude MUI FormHelperText, Mui-error, role=alert from DOM name candidates
    const card = new MockElement('DIV');
    card.appendChild(new MockElement('H3', {}, 'בחירת נהג'));
    const inp = new MockElement('INPUT', { type: 'text', name: 'id' });
    inp.value = '211111222';
    card.appendChild(inp);
    const helperEl = new MockElement('P', { class: 'MuiFormHelperText-root' }, 'יוסי לוי');
    const errEl = new MockElement('SPAN', { class: 'Mui-error' }, 'דני כהן');
    const alertEl = new MockElement('DIV', { role: 'alert' }, 'משה דוד');
    card.appendChild(helperEl);
    card.appendChild(errEl);
    card.appendChild(alertEl);
    h.rootDoc.appendChild(card);

    assert.strictEqual(
      h.api.extractResolvedNameFromRoleCard(card, inp),
      '',
      'C2: FormHelperText / Mui-error / role=alert excluded from name candidates'
    );

    console.log('PASS: Test 9 - C2 whole-word name validation (האני/ראני) & MUI helper/error/alert exclusion');
  }

  // -------------------------------------------------------------------------
  // Test 10 (C3): extractOfficialIdFromObj left-pads 7-8 digit numeric IDs to 9 digits
  // -------------------------------------------------------------------------
  {
    const h = createHarness();
    assert.strictEqual(h.api.extractOfficialIdFromObj({ id: 12345678 }), '012345678', 'C3: 8-digit numeric ID padded to 9');
    assert.strictEqual(h.api.extractOfficialIdFromObj({ tz: 1234567 }), '001234567', 'C3: 7-digit numeric ID padded to 9');
    assert.strictEqual(h.api.extractOfficialIdFromObj({ id: '201111222' }), '201111222', 'C3: 9-digit string preserved');
    assert.strictEqual(h.api.extractOfficialIdFromObj({ id: 12345 }), '12345', 'C3: <7 digits not padded');

    console.log('PASS: Test 10 - C3 extractOfficialIdFromObj left-pads 7-8 digit numeric IDs');
  }

  // -------------------------------------------------------------------------
  // Test 11 (C4): Diagnostic exports & aria labels mask 7-9 digit runs (also with hyphens/spaces)
  // -------------------------------------------------------------------------
  {
    const h = createHarness();
    assert.strictEqual(h.api.maskIdsInDiagText('ת"ז 123456789'), 'ת"ז ******789');
    assert.strictEqual(h.api.maskIdsInDiagText('ID 123-456-789!'), 'ID ******789!');
    assert.strictEqual(h.api.maskIdsInDiagText('ID 12 345 678'), 'ID *****678');
    assert.strictEqual(h.api.maskIdsInDiagText('7-digit 1234567'), '7-digit ****567');
    assert.strictEqual(h.api.maskIdsInDiagText('plate 123456'), 'plate 123456');

    const ui = buildStep2RoleCards(h.rootDoc);
    ui.drvInput.attrs['aria-label'] = 'נהג 201-234-567';
    const report = JSON.stringify(h.api.inspectStep2OfficialFields());
    assert(!report.includes('201-234-567'), 'C4: aria-label 9-digit hyphenated ID masked');
    assert(report.includes('******567'), 'C4: aria-label retains last 3 digits');

    console.log('PASS: Test 11 - C4 diag & aria-label masking for 7-9 digit runs with hyphens/spaces');
  }

  // -------------------------------------------------------------------------
  // Test 12 (C7): extractOpenTicketCrewNamesByRole preserves hyphens inside Hebrew names (e.g. אבי-חי)
  // -------------------------------------------------------------------------
  {
    const h = createHarness();
    const ticketWrap = new MockElement('DIV');
    ticketWrap.appendChild(new MockElement('H2', {}, 'צוות משימה'));
    ticketWrap.appendChild(new MockElement('DIV', {}, 'אבי-חי כהן - נהג'));
    ticketWrap.appendChild(new MockElement('DIV', {}, 'מפקד משימה: בן-ציון לוי'));
    ticketWrap.appendChild(new MockElement('DIV', {}, 'שם המפקד משלח - אבי-חי'));
    h.rootDoc.appendChild(ticketWrap);

    const crew = h.api.extractOpenTicketCrewNamesByRole();
    assert.strictEqual(crew['נהג'], 'אבי-חי כהן', 'C7: Hyphenated name before role preserved');
    assert.strictEqual(crew['מפקד משימה'], 'בן-ציון לוי', 'C7: Hyphenated name after colon preserved');

    console.log('PASS: Test 12 - C7 hyphenated Hebrew names (אבי-חי) preserved in crew extraction');
  }


  // -------------------------------------------------------------------------
  // Test 13: SmartBase returned no name for an ID at step 2; the name shown later in the ticket crew section is paired by role
  // -------------------------------------------------------------------------
  {
    const h = createHarness();
    const ui = buildStep2RoleCards(h.rootDoc);
    const res = await h.api.fillAndVerifyOfficialRole(2, '288888888', 120);
    assert.strictEqual(res.resolved, false);
    assert.strictEqual(h.appData.people.some(p => p.id === '288888888'), false, 'nothing saved yet');
    // The ticket page later shows the name next to the role: it is paired with the remembered ID and saved (ID + name + role only)
    h.resetDoc();
    const ticketWrap = new MockElement('DIV');
    ticketWrap.appendChild(new MockElement('H2', {}, 'צוות משימה'));
    const crewRow = new MockElement('DIV');
    crewRow.appendChild(new MockElement('DIV', {}, 'אוריאל ששון'));
    crewRow.appendChild(new MockElement('DIV', {}, 'מפקד משלח'));
    crewRow.appendChild(new MockElement('A', { href: 'tel:0509998888' }, '📞'));
    ticketWrap.appendChild(crewRow);
    h.rootDoc.appendChild(ticketWrap);
    h.api.learnNamesFromSmartBaseState(true);
    
    assert.deepStrictEqual(plain(h.appData.people.find(p => p.id === '288888888')), { id: '288888888', name: 'אוריאל ששון', role: 'מפקד משלח' }, 'name from ticket crew section paired with the ID SmartBase could not resolve');
    console.log('PASS: Test 13 - unknown ID leaves no placeholder (crew hint kept for ticket page)');
  }

  // Test 14: two roles share the same unresolved ID; ticket crew lists the person under both roles
  {
    const h = createHarness();
    const ui = buildStep2RoleCards(h.rootDoc);
    await h.api.fillAndVerifyOfficialRole(2, '277777777', 120);
    await h.api.fillAndVerifyOfficialRole(3, '277777777', 120);
    h.resetDoc();
    const w = new MockElement('DIV');
    w.appendChild(new MockElement('H2', {}, 'צוות משימה'));
    for (const role of ['מפקד משלח', 'מפקד משימה']) {
      const r = new MockElement('DIV');
      r.appendChild(new MockElement('DIV', {}, 'דן לוי'));
      r.appendChild(new MockElement('DIV', {}, role));
      r.appendChild(new MockElement('A', { href: 'tel:0509998888' }, '📞'));
      w.appendChild(r);
    }
    h.rootDoc.appendChild(w);
    h.api.learnNamesFromSmartBaseState(true);
    const got = h.appData.people.filter(p => p.id === '277777777');
    assert(got.length >= 1 && got.every(p => p.name === 'דן לוי'), 'shared ID saved with ticket name');
    console.log('PASS: Test 14 - shared ID across roles');
  }

  console.log('\nAll 14 Task 3 tests passed.');
}

runTests().catch(err => {
  console.error(err);
  process.exit(1);
});
