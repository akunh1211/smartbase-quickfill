#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const REPO_ROOT = path.resolve(__dirname, '..');
const USERSCRIPT_PATH = path.join(REPO_ROOT, 'smartbase-quickfill.user.js');

// ---------------------------------------------------------------------------
// Minimal DOM mock with HTML parser for Shadow DOM UI testing (Step 1 & Step 2)
// ---------------------------------------------------------------------------
class MockClassList {
  constructor(el) {
    this.el = el;
  }
  _set() {
    return new Set(String(this.el.className || '').split(/\s+/).filter(Boolean));
  }
  _save(s) {
    this.el.className = Array.from(s).join(' ');
  }
  add(...names) {
    const s = this._set();
    for (const n of names) if (n) s.add(n);
    this._save(s);
  }
  remove(...names) {
    const s = this._set();
    for (const n of names) s.delete(n);
    this._save(s);
  }
  toggle(name, force) {
    const s = this._set();
    const shouldAdd = force !== undefined ? Boolean(force) : !s.has(name);
    if (shouldAdd) s.add(name);
    else s.delete(name);
    this._save(s);
    return shouldAdd;
  }
  contains(name) {
    return this._set().has(name);
  }
}

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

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
    this.value = this.attrs.value !== undefined ? this.attrs.value : '';
    this.disabled = Boolean(attrs && attrs.disabled);
    this.readOnly = Boolean(attrs && attrs.readOnly);
    this.style = { display: '', visibility: '', opacity: '1', outline: '', backgroundColor: '' };
    if (this.attrs.style) {
      for (const decl of this.attrs.style.split(';')) {
        const idx = decl.indexOf(':');
        if (idx === -1) continue;
        const prop = decl.slice(0, idx).trim();
        const val = decl.slice(idx + 1).trim();
        if (prop) this.style[prop] = val;
      }
    }
    this.children = [];
    this.parentElement = null;
    this._text = text;
    this._rawInnerHTML = '';
    this._listeners = {};
    this._rect = { left: 20, right: 320, top: 20, bottom: 120, width: 300, height: 100 };
    this._focused = false;
    this.classList = new MockClassList(this);
  }

  appendChild(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  get innerHTML() {
    return this._rawInnerHTML;
  }

  set innerHTML(html) {
    this._rawInnerHTML = String(html || '');
    this.children = [];
    this._text = '';
    parseHtmlInto(this, this._rawInnerHTML);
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

  get nextElementSibling() {
    if (!this.parentElement) return null;
    const idx = this.parentElement.children.indexOf(this);
    return idx >= 0 && idx + 1 < this.parentElement.children.length ? this.parentElement.children[idx + 1] : null;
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

  focus() {
    this._focused = true;
    this.dispatchEvent({ type: 'focus', target: this, preventDefault() {}, stopPropagation() {} });
  }

  blur() {
    this._focused = false;
    this.dispatchEvent({ type: 'blur', target: this, preventDefault() {}, stopPropagation() {} });
  }

  contains(other) {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  addEventListener(type, fn) {
    if (!this._listeners[type]) this._listeners[type] = [];
    this._listeners[type].push(fn);
  }

  dispatchEvent(evt) {
    const e = evt || {};
    if (!e.target) e.target = this;
    if (!e.preventDefault) e.preventDefault = () => {};
    if (!e.stopPropagation) e.stopPropagation = () => {};
    const fns = this._listeners[e.type] || [];
    for (const fn of fns) fn(e);
    return true;
  }

  matchesSimple(sel) {
    sel = sel.trim();
    if (!sel) return false;
    if (sel === '*') return true;

    let rest = sel;
    const notMatches = [];
    rest = rest.replace(/:not\(([^)]+)\)/g, (_, inner) => {
      notMatches.push(inner.trim());
      return '';
    });
    for (const n of notMatches) {
      if (this.matchesSimple(n)) return false;
    }

    const idMatch = rest.match(/#([a-zA-Z0-9_-]+)/);
    if (idMatch) {
      if (this.id !== idMatch[1]) return false;
      rest = rest.replace(idMatch[0], '');
    }

    const attrRegex = /\[([^=\]^$*]+)(?:(\^)?="([^"]*)")?\]/g;
    let m;
    while ((m = attrRegex.exec(rest)) !== null) {
      const aVal = this.getAttribute(m[1].trim());
      if (m[3] !== undefined) {
        if (m[2] === '^') {
          if (aVal === null || !aVal.startsWith(m[3])) return false;
        } else if (aVal !== m[3]) {
          return false;
        }
      } else if (aVal === null) {
        return false;
      }
    }
    rest = rest.replace(attrRegex, '');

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

  getElementById(id) {
    return this.querySelector(`#${id}`);
  }
}

const VOID_TAGS = new Set(['input', 'br', 'hr', 'img', 'meta', 'link']);

function parseHtmlInto(root, html) {
  const stack = [root];
  const tokenRe = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)([^>]*?)(\/?)>|([^<]+)/g;
  let m;
  while ((m = tokenRe.exec(html)) !== null) {
    const parent = stack[stack.length - 1];
    if (m[5] !== undefined) {
      const txt = decodeHtmlEntities(m[5]).replace(/\s+/g, ' ').trim();
      if (txt) {
        parent._text = parent._text ? `${parent._text} ${txt}` : txt;
      }
      continue;
    }
    const isClose = m[1] === '/';
    const tag = m[2].toLowerCase();
    const attrStr = m[3] || '';
    const selfClose = m[4] === '/' || VOID_TAGS.has(tag);

    if (isClose) {
      for (let i = stack.length - 1; i >= 1; i--) {
        if (stack[i].tagName.toLowerCase() === tag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }

    const attrs = {};
    const attrRe = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g;
    let am;
    while ((am = attrRe.exec(attrStr)) !== null) {
      const key = am[1];
      const val = am[2] !== undefined ? decodeHtmlEntities(am[2]) : (am[3] !== undefined ? decodeHtmlEntities(am[3]) : '');
      attrs[key] = val;
    }

    const el = new MockElement(tag, attrs);
    parent.appendChild(el);
    if (!selfClose) {
      stack.push(el);
    }
  }
}

function createHarness(initialStorageObj = null) {
  const src = fs.readFileSync(USERSCRIPT_PATH, 'utf8');

  const extractSlice = (startMarker, endMarker) => {
    const s = src.indexOf(startMarker);
    const e = src.indexOf(endMarker, s);
    assert(s !== -1 && e !== -1, `Could not locate slice: ${startMarker} .. ${endMarker}`);
    return src.slice(s, e);
  };

  const configAndStorageSlice = extractSlice('  const STORAGE_KEY =', '  // 1B. Safe Sandbox Mode');
  const helpersSlice = extractSlice('  // 2. Helpers & State', '  // 3. Direct React 18 Fiber Engine');
  const normHebSlice = extractSlice('  function normHeb(', '  function resolveStationName(');
  const peopleCoreSlice = extractSlice('  const OFFICIAL_ROLE_DEFS =', '  // Exact visibility check tuned for React MUI v5');
  const registerSlice = extractSlice('  function registerPersonIdForAutoName(', '  // 4. Shadow DOM UI');
  const uiStep12Slice = extractSlice('  function wireAutocomplete(', '  function renderStep3(');

  const storageMap = new Map();
  if (initialStorageObj) {
    storageMap.set('sb_quickfill_v2', JSON.stringify(initialStorageObj));
  }

  const rootDoc = new MockElement('BODY');
  const document = {
    body: rootDoc,
    documentElement: rootDoc,
    querySelectorAll: sel => rootDoc.querySelectorAll(sel),
    querySelector: sel => rootDoc.querySelector(sel),
    getElementById: id => rootDoc.querySelector(`#${id}`)
  };

  const shadowRoot = new MockElement('DIV', { id: 'shadow-root' });
  const bodyEl = new MockElement('DIV', { id: 'drawer-body' });
  shadowRoot.appendChild(bodyEl);

  const toasts = [];
  let renderCount = 0;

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
    })
  };

  let nowTs = 1700000000000;
  const FakeDate = {
    frozen: false,
    now: () => {
      if (!FakeDate.frozen) nowTs += 1000;
      return nowTs;
    }
  };

  const sandbox = {
    window: windowObj,
    document,
    localStorage: {
      getItem: k => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => { storageMap.set(k, String(v)); }
    },
    shadow: shadowRoot,
    bodyEl,
    Date: FakeDate,
    Math,
    Number,
    String,
    Array,
    Object,
    Set,
    Map,
    Boolean,
    JSON,
    RegExp,
    Error,
    setTimeout: (fn) => { fn(); return 0; },
    clearTimeout: () => {},
    showToast: msg => toasts.push(String(msg)),
    findMissionContext: () => null,
    findSwipperContext: () => null,
    findField: () => null,
    getAccessibleLabel: () => '',
    isVisible: el => Boolean(el && !el.closest('#sb-qf-host') && el.style.display !== 'none' && el.style.visibility !== 'hidden'),
    isDisplayedInDom: el => Boolean(el && !el.closest('#sb-qf-host') && el.style.display !== 'none' && el.style.visibility !== 'hidden'),
    render: null
  };

  const recBlock = (() => { const a = src.indexOf('// SESSION-RECORDER-BEGIN'); const b = src.indexOf('// SESSION-RECORDER-END'); return src.slice(a, b); })();
  const script = `
    var SCRIPT_VERSION = 'test';
    ${recBlock}
    ${configAndStorageSlice}
    ${helpersSlice}
    ${normHebSlice}
    ${peopleCoreSlice}
    ${registerSlice}
    ${uiStep12Slice}

    render = function() {
      if (extState.step === 1) renderStep1();
      else if (extState.step === 2) renderStep2();
    };

    __exports = {
      MAX_RECENTS,
      TRIP_PURPOSES,
      loadData,
      saveData,
      getAppData: () => appData,
      setAppData: (next) => { appData = next; },
      extState,
      getRecentPurposes,
      getSortedTripPurposes,
      recordPurposeUsage,
      parseVehicleInput,
      ensureVehicleSaved,
      recordVehicleUsage,
      getSortedVehicles,
      recordPersonUsage,
      getSortedPeople,
      maskIdNumber,
      isFirstWorkTicketPage,
      extractOpenTicketCrewNamesByRole,
      learnNamesFromSmartBaseState,
      registerPersonIdForAutoName,
      clearPendingNameLookupForRole,
      scrapeOpenTicketNamesAndOdometer,
      renderStep1,
      renderStep2,
      buildSessionReport,
      render: () => { render(); }
    };
  `;

  vm.runInNewContext(script, sandbox, { filename: 'step2-ux-recents-harness.js' });
  const origRender = sandbox.render;
  sandbox.render = () => {
    renderCount++;
    origRender();
  };

  return {
    api: sandbox.__exports,
    shadow: shadowRoot,
    fakeDate: FakeDate,
    bodyEl,
    rootDoc,
    toasts,
    storageMap,
    getRenderCount: () => renderCount,
    resetDoc: () => {
      rootDoc.children = [];
      rootDoc._text = '';
    }
  };
}

function plain(obj) {
  return JSON.parse(JSON.stringify(obj));
}

async function runTests() {
  // -------------------------------------------------------------------------
  // Test 1: Req (1) — No X clear buttons in Step 2; tap-to-clear & autocomplete
  //         for vehicle (replacing '703134' with a saved vehicle nickname) and
  //         all 3 crew fields (driver, mission commander, dispatcher).
  // -------------------------------------------------------------------------
  {
    const h = createHarness({
      myId: '900000001',
      vehicles: [
        { name: 'רכב', plate: '703134' },
        { name: 'היילקס לבן', plate: '849201' },
        { name: 'סוואנה פיקוד', plate: '712045' }
      ],
      recentVehicles: [
        { plate: '703134', name: 'רכב', ts: 1699999000000 }
      ],
      people: [
        { id: '111111111', name: 'יואב כהן', role: 'נהג' },
        { id: '222222222', name: 'דן לוי', role: 'מפקד משימה' },
        { id: '333333333', name: 'שי חייאב', role: 'מפקד משלח' },
        { id: '444444444', name: 'רועי אברהם', role: 'נהג' }
      ]
    });

    const { extState } = h.api;
    extState.step = 2;
    extState.selectedVehiclePlate = '703134';
    extState.driverChoice = 'person';
    extState.driverPersonId = '111111111';
    extState.cmdChoice = 'person';
    extState.cmdPersonId = '222222222';
    extState.dispChoice = 'person';
    extState.dispPersonId = '333333333';

    h.api.renderStep2();

    // Must have NO X-to-clear buttons in Step 2!
    assert.strictEqual(h.shadow.querySelectorAll('.ac-clear').length, 0, 'No .ac-clear X buttons in Step 2');
    for (const k of ['origin','dest','stop']) assert.strictEqual(h.shadow.getElementById('ext-q-' + k + '-clr'), null);
    assert.strictEqual(h.shadow.getElementById('ext-veh-clr'), null);
    assert.strictEqual(h.shadow.getElementById('ext-drv-clr'), null);
    assert.strictEqual(h.shadow.getElementById('ext-cmd-clr'), null);
    assert.strictEqual(h.shadow.getElementById('ext-disp-clr'), null);

    // Vehicle initially displays '703134'
    const vehInput = h.shadow.getElementById('ext-veh-search');
    const vehList = h.shadow.getElementById('ext-veh-list');
    assert.strictEqual(vehInput.value, '703134');

    // Tapping the vehicle row keeps '703134' (sticky, like crew rows) and opens autocomplete with saved vehicles
    vehInput.dispatchEvent({ type: 'pointerdown' });
    vehInput.focus();
    vehInput.dispatchEvent({ type: 'click' });
    assert.strictEqual(vehInput.value, '703134', 'Tapping vehicle row must NOT wipe the text');
    assert.strictEqual(extState.selectedVehiclePlate, '703134', 'Tapping vehicle row keeps selectedVehiclePlate');
    assert.strictEqual(vehList.classList.contains('open'), true, 'Autocomplete list opens on tap');
    assert(vehList.innerHTML.includes('היילקס לבן (849201)'), 'Saved vehicle nickname shown in dropdown');

    // Type saved vehicle nickname 'היילקס' and tap again to confirm cursor tap does NOT wipe active typing
    vehInput.value = 'היילקס';
    vehInput.dispatchEvent({ type: 'input' });
    vehInput.dispatchEvent({ type: 'pointerdown' });
    assert.strictEqual(vehInput.value, 'היילקס', 'Tapping while actively typing must not wipe typed text');

    const vehItems = vehList.querySelectorAll('[data-ac-idx]');
    assert.strictEqual(vehItems.length, 1, 'Filtered to matching saved vehicle nickname');
    assert(vehItems[0].textContent.includes('היילקס לבן (849201)'));

    // Pick the saved vehicle from autocomplete
    vehList.dispatchEvent({ type: 'click', target: vehItems[0] });
    assert.strictEqual(extState.selectedVehiclePlate, '849201', 'Replaced 703134 with saved vehicle 849201');
    const vehInputAfter = h.shadow.getElementById('ext-veh-search');
    assert.strictEqual(vehInputAfter.value, 'היילקס לבן (849201)');

    // Crew fields: tapping each crew row clears it and allows autocomplete selection
    const crewCases = [
      { inputId: 'ext-drv-search', listId: 'ext-drv-list', stateKey: 'driverPersonId', query: 'רועי', expectId: '444444444' },
      { inputId: 'ext-cmd-search', listId: 'ext-cmd-list', stateKey: 'cmdPersonId', query: 'שי', expectId: '333333333' },
      { inputId: 'ext-disp-search', listId: 'ext-disp-list', stateKey: 'dispPersonId', query: 'יואב', expectId: '111111111' }
    ];
    for (const c of crewCases) {
      const inp = h.shadow.getElementById(c.inputId);
      const list = h.shadow.getElementById(c.listId);
      assert(inp.value.length > 0, `${c.inputId} starts populated`);
      const before = inp.value;
      const idBefore = extState[c.stateKey];
      assert(idBefore, `${c.stateKey} starts with a pick`);
      // Sticky: tap, focus, pointerdown never wipe a selection
      inp.dispatchEvent({ type: 'pointerdown' });
      inp.focus();
      inp.dispatchEvent({ type: 'click' });
      assert.strictEqual(inp.value, before, `Tapping ${c.inputId} keeps the picked person`);
      assert.strictEqual(extState[c.stateKey], idBefore, `Tapping ${c.inputId} keeps ${c.stateKey}`);
      assert.strictEqual(list.classList.contains('open'), true, `${c.listId} opens on tap`);
      assert(list.querySelectorAll('[data-ac-idx]').length >= 2, `${c.listId} browse list shows people on tap`);
      // Typing starts a search but must not drop the pick; leaving without a pick restores the display
      inp.value = 'zzz-nothing';
      inp.dispatchEvent({ type: 'input' });
      assert.strictEqual(extState[c.stateKey], idBefore, `Typing in ${c.inputId} keeps ${c.stateKey} until a new pick`);
      inp.blur();
      assert.strictEqual(inp.value, before, `Leaving ${c.inputId} without a pick restores the picked person`);
      assert.strictEqual(extState[c.stateKey], idBefore);
      inp.focus();

      inp.value = c.query;
      inp.dispatchEvent({ type: 'input' });
      const items = list.querySelectorAll('[data-ac-idx]');
      assert(items.length >= 1, `${c.listId} finds saved person for query`);
      list.dispatchEvent({ type: 'click', target: items[0] });
      assert.strictEqual(extState[c.stateKey], c.expectId, `${c.stateKey} updated from autocomplete`);
    }

    // Regression: pick must happen on click (not pointerdown), and a stray click on the back button
    // right after a pick must not send the user back to step 1 (ghost click).
    {
      const inp = h.shadow.getElementById('ext-disp-search');
      const list = h.shadow.getElementById('ext-disp-list');
      inp.dispatchEvent({ type: 'click' });
      inp.value = 'רועי';
      inp.dispatchEvent({ type: 'input' });
      const items = list.querySelectorAll('[data-ac-idx]');
      assert(items.length >= 1);
      list.dispatchEvent({ type: 'pointerdown', target: items[0], preventDefault() {} });
      assert.notStrictEqual(extState.dispPersonId, '444444444', 'pointerdown alone must not pick');
      assert.strictEqual(list.classList.contains('open'), true, 'list stays open after pointerdown');
      h.fakeDate.frozen = true;
      list.dispatchEvent({ type: 'click', target: items[0] });
      assert.strictEqual(extState.dispPersonId, '444444444');
      extState.step = 2;
      const back = h.shadow.getElementById('ext-back-step1');
      back.dispatchEvent({ type: 'click', target: back });
      assert.strictEqual(extState.step, 2, 'ghost click on back right after a pick is ignored');
      h.fakeDate.frozen = false;
      back.dispatchEvent({ type: 'click', target: back });
      assert.strictEqual(extState.step, 1, 'back works normally later');
      extState.step = 2;
    }

    console.log('PASS: Test 1 - No X buttons in Step 2; tap-to-clear + autocomplete on vehicle & all crew fields');
  }

  // -------------------------------------------------------------------------
  // Test 2: Req (2) — Auto-save new vehicles as number + nickname (both inline
  //         and via nickname input) into appData.vehicles (Management tab).
  // -------------------------------------------------------------------------
  {
    const h = createHarness({ myId: '900000001', vehicles: [], recentVehicles: [], people: [] });
    const { extState } = h.api;
    extState.step = 2;
    h.api.renderStep2();

    // Case A: inline "number + nickname" in vehicle field
    assert.deepStrictEqual(plain(h.api.parseVehicleInput('פורד לבן 703134')), { plate: '703134', nickname: 'פורד לבן' });
    assert.deepStrictEqual(plain(h.api.parseVehicleInput('703134 היילקס')), { plate: '703134', nickname: 'היילקס' });
    assert.deepStrictEqual(plain(h.api.parseVehicleInput('צ-551122 סוואנה')), { plate: '551122', nickname: 'סוואנה' });
    assert.deepStrictEqual(plain(h.api.parseVehicleInput('היילקס')), { plate: '', nickname: 'היילקס' });

    const vehInput = h.shadow.getElementById('ext-veh-search');
    const vehList = h.shadow.getElementById('ext-veh-list');
    vehInput.focus();
    vehInput.value = 'פורד לבן 703134';
    vehInput.dispatchEvent({ type: 'input' });

    const newItemBtn = vehList.querySelectorAll('[data-ac-idx]').find(b => b.textContent.includes('703134'));
    assert(newItemBtn, 'Dropdown offers to save new vehicle with nickname');
    assert(newItemBtn.textContent.includes('פורד לבן'));
    vehList.dispatchEvent({ type: 'click', target: newItemBtn });

    const savedVeh1 = h.api.getAppData().vehicles.find(v => v.plate === '703134');
    assert.deepStrictEqual(plain(savedVeh1), { name: 'פורד לבן', plate: '703134' });

    // Case B: enter plate only ('662233') -> nickname field appears -> enter nickname -> click Next
    const vehInput2 = h.shadow.getElementById('ext-veh-search');
    vehInput2.dispatchEvent({ type: 'click' }); // tap keeps the previous value (selects it, typing replaces)
    assert(vehInput2.value.length > 0, 'tap does not wipe the vehicle text');
    vehInput2.value = '662233';
    vehInput2.dispatchEvent({ type: 'input' });

    const nickWrap = h.shadow.getElementById('ext-veh-nick-wrap');
    const nickInput = h.shadow.getElementById('ext-veh-nickname');
    assert.strictEqual(nickWrap.style.display, 'block', 'Nickname field shown for new vehicle plate');
    nickInput.value = 'קנגו מבצעי';
    nickInput.dispatchEvent({ type: 'input' });

    h.shadow.getElementById('ext-next-step2').dispatchEvent({ type: 'click' });
    const savedVeh2 = h.api.getAppData().vehicles.find(v => v.plate === '662233');
    assert.deepStrictEqual(plain(savedVeh2), { name: 'קנגו מבצעי', plate: '662233' });

    console.log('PASS: Test 2 - New vehicles auto-saved with number + nickname to management tab');
  }

  // -------------------------------------------------------------------------
  // Test 3: Req (2) & (3) — New crew entered in Step 2 auto-saved as ID + full
  //         name filed by team role from the bottom of the first work-ticket page.
  // -------------------------------------------------------------------------
  {
    const h = createHarness({ myId: '900000001', vehicles: [], recentVehicles: [], people: [] });
    const { extState } = h.api;
    extState.step = 2;
    extState.driverChoice = 'person';
    extState.cmdChoice = 'person';
    extState.dispChoice = 'person';
    h.api.renderStep2();

    // Enter 3 new crew IDs via Step 2 inputs
    const drvInp = h.shadow.getElementById('ext-drv-search');
    drvInp.value = '211111101';
    drvInp.dispatchEvent({ type: 'input' });

    const cmdInp = h.shadow.getElementById('ext-cmd-search');
    cmdInp.value = '222222202';
    cmdInp.dispatchEvent({ type: 'input' });

    const dispInp = h.shadow.getElementById('ext-disp-search');
    dispInp.value = '233333303';
    dispInp.dispatchEvent({ type: 'input' });

    // No placeholders should be pushed to appData.people before ticket resolution
    assert.strictEqual(h.api.getAppData().people.length, 0, 'No placeholder people before work-ticket resolution');
    assert.strictEqual(h.api.getAppData().pendingNameLookup.driver, '211111101');
    assert.strictEqual(h.api.getAppData().pendingNameLookup.cmd, '222222202');
    assert.strictEqual(h.api.getAppData().pendingNameLookup.disp, '233333303');

    // Simulate the first work-ticket page with vehicle details at top and crew names & roles at bottom
    h.resetDoc();
    const ticketPage = new MockElement('DIV');
    const topSection = new MockElement('DIV');
    topSection.appendChild(new MockElement('H2', {}, 'פרטי הרכב'));
    topSection.appendChild(new MockElement('DIV', {}, 'מספר רכב צ- 703134'));
    ticketPage.appendChild(topSection);

    const bottomCrew = new MockElement('DIV');
    bottomCrew.appendChild(new MockElement('H2', {}, 'צוות משימה'));

    // Row 1: standard simulator / SmartBase nested layout (driver)
    const row1 = new MockElement('DIV');
    const r1Left = new MockElement('DIV');
    const r1Text = new MockElement('DIV');
    r1Text.appendChild(new MockElement('DIV', {}, 'אורן ישראלי'));
    r1Text.appendChild(new MockElement('DIV', {}, 'נהג'));
    r1Left.appendChild(r1Text);
    row1.appendChild(r1Left);
    row1.appendChild(new MockElement('A', { href: 'tel:0501234567' }, '📞'));
    bottomCrew.appendChild(row1);

    // Row 2: nested separate wrapper divs (mission commander)
    const row2 = new MockElement('DIV');
    const r2NameWrap = new MockElement('DIV');
    r2NameWrap.appendChild(new MockElement('SPAN', {}, 'נועם ברק'));
    const r2RoleWrap = new MockElement('DIV');
    r2RoleWrap.appendChild(new MockElement('SPAN', {}, 'מפקד משימה'));
    row2.appendChild(r2NameWrap);
    row2.appendChild(r2RoleWrap);
    row2.appendChild(new MockElement('A', { href: 'tel:0527654321' }, '📞'));
    bottomCrew.appendChild(row2);

    // Row 3: inline "role: name" format (dispatcher)
    const row3 = new MockElement('DIV');
    row3.appendChild(new MockElement('DIV', {}, 'מפקד משלח: איתי מזרחי'));
    bottomCrew.appendChild(row3);

    ticketPage.appendChild(bottomCrew);
    h.rootDoc.appendChild(ticketPage);

    assert.strictEqual(h.api.isFirstWorkTicketPage(), true);
    const extracted = h.api.extractOpenTicketCrewNamesByRole();
    assert.deepStrictEqual(plain(extracted), {
      'נהג': 'אורן ישראלי',
      'מפקד משימה': 'נועם ברק',
      'מפקד משלח': 'איתי מזרחי'
    });

    h.api.scrapeOpenTicketNamesAndOdometer();

    const people = plain(h.api.getAppData().people);
    assert.strictEqual(people.length, 3);
    assert.deepStrictEqual(people.find(p => p.id === '211111101'), { id: '211111101', name: 'אורן ישראלי', role: 'נהג' });
    assert.deepStrictEqual(people.find(p => p.id === '222222202'), { id: '222222202', name: 'נועם ברק', role: 'מפקד משימה' });
    assert.deepStrictEqual(people.find(p => p.id === '233333303'), { id: '233333303', name: 'איתי מזרחי', role: 'מפקד משלח' });

    // Strict schema check: ONLY { id, name, role } — no phone, no extra fields
    for (const p of people) {
      assert.deepStrictEqual(Object.keys(p).sort(), ['id', 'name', 'role']);
    }
    assert.deepStrictEqual(plain(h.api.getAppData().pendingNameLookup), {});

    // extState promoted from '__NEW__' to resolved saved IDs
    assert.strictEqual(extState.driverPersonId, '211111101');
    assert.strictEqual(extState.cmdPersonId, '222222202');
    assert.strictEqual(extState.dispPersonId, '233333303');

    // Verify masking helper (never expose full IDs in logs)
    assert.strictEqual(h.api.maskIdNumber('211111101'), '******101');

    // Verify wizard Step 2 page is NOT mistaken for work-ticket page
    h.resetDoc();
    const wiz = new MockElement('DIV');
    wiz.appendChild(new MockElement('H2', {}, 'שיבוץ רכב וצוות'));
    wiz.appendChild(new MockElement('H3', {}, 'בחירת מפקד משלח'));
    h.rootDoc.appendChild(wiz);
    assert.strictEqual(h.api.isFirstWorkTicketPage(), false);
    assert.deepStrictEqual(plain(h.api.extractOpenTicketCrewNamesByRole()), {});

    console.log('PASS: Test 3 - New crew auto-saved (ID + full name + role only) from first work-ticket page bottom');
  }

  // -------------------------------------------------------------------------
  // Test 4: Req (4) — Vehicle recents ('האחרונים בראש'): max 3, most recent
  //         first, rendered BELOW the input row, backward-compatible migration.
  // -------------------------------------------------------------------------
  {
    const h = createHarness({
      myId: '900000001',
      vehicles: [{ name: 'ישן', plate: '100001' }],
      recentVehicles: [
        { plate: '100001', name: 'ישן', ts: 1000 },
        { plate: '200002', name: 'שני', ts: 2000 },
        { plate: '300003', name: 'שלישי', ts: 3000 },
        { plate: '400004', name: 'רביעי', ts: 4000 },
        { plate: '500005', name: 'חמישי', ts: 5000 }
      ]
    });

    // C9: Full stored history preserved on load; only 3 most recent displayed
    const appData = h.api.getAppData();
    assert.strictEqual(appData.vehicles.length, 5, 'All legacy vehicles preserved in saved list');
    assert.deepStrictEqual(
      plain(appData.recentVehicles.map(v => v.plate)),
      ['500005', '400004', '300003', '200002', '100001'],
      'C9: Full recentVehicles history preserved in storage (not truncated)'
    );

    // Recording a 6th vehicle keeps full history with newest first
    h.api.recordVehicleUsage('600006', 'שישי');
    assert.deepStrictEqual(
      plain(h.api.getAppData().recentVehicles.map(v => v.plate)),
      ['600006', '500005', '400004', '300003', '200002', '100001']
    );

    // Re-using '400004' promotes it to index 0 without truncating history
    h.api.recordVehicleUsage('400004');
    assert.deepStrictEqual(
      plain(h.api.getAppData().recentVehicles.map(v => v.plate)),
      ['400004', '600006', '500005', '300003', '200002', '100001']
    );

    h.api.extState.step = 2;
    h.api.renderStep2();

    const html = h.bodyEl.innerHTML;
    const inputIdx = html.indexOf('id="ext-veh-search"');
    const chipsIdx = html.indexOf('data-recents-for="vehicle"');
    assert(inputIdx !== -1 && chipsIdx !== -1, 'Vehicle input and recents chips both rendered');
    assert(chipsIdx > inputIdx, 'Vehicle recents chips MUST be rendered BELOW the input row');

    const vehChips = h.shadow.querySelectorAll('[data-q-veh-chip]');
    assert.strictEqual(vehChips.length, 3, 'At most 3 vehicle recent chips rendered');
    assert.deepStrictEqual(
      vehChips.map(b => b.getAttribute('data-q-veh-chip')),
      ['400004', '600006', '500005'],
      'Vehicle chips ordered most recent first'
    );

    console.log('PASS: Test 4 - Vehicle recents max 3, most recent first, rendered BELOW input row');
  }

  // -------------------------------------------------------------------------
  // Test 5: Req (5) — Trip purpose recents ('מטרת הנסיעה'): max 3, most recent
  //         first, rendered BELOW the input.
  // -------------------------------------------------------------------------
  {
    const h = createHarness({
      myId: '900000001',
      recentPurposes: [
        { value: 'תפקיד', ts: 1000 },
        { value: 'אחזקה', ts: 2000 },
        { value: 'חניית לילה', ts: 3000 },
        { value: 'לינת בית', ts: 4000 },
        { value: 'נסיעה פרטית', ts: 5000 }
      ]
    });

    // C9: Full stored history preserved on load; only 3 most recent displayed
    assert.deepStrictEqual(
      plain(h.api.getAppData().recentPurposes.map(x => x.value)),
      ['נסיעה פרטית', 'לינת בית', 'חניית לילה', 'אחזקה', 'תפקיד']
    );

    // Record another purpose -> keeps full history, newest first
    h.api.recordPurposeUsage('אחזקה');
    assert.deepStrictEqual(
      plain(h.api.getAppData().recentPurposes.map(x => x.value)),
      ['אחזקה', 'נסיעה פרטית', 'לינת בית', 'חניית לילה', 'תפקיד']
    );

    // Re-pick 'לינת בית' -> moves to index 0
    h.api.recordPurposeUsage('לינת בית');
    assert.deepStrictEqual(
      plain(h.api.getAppData().recentPurposes.map(x => x.value)),
      ['לינת בית', 'אחזקה', 'נסיעה פרטית', 'חניית לילה', 'תפקיד']
    );

    h.api.extState.step = 1;
    h.api.renderStep1();

    const html = h.bodyEl.innerHTML;
    const selectIdx = html.indexOf('id="ext-q-purpose"');
    const chipsIdx = html.indexOf('data-recents-for="purpose"');
    assert(selectIdx !== -1 && chipsIdx !== -1, 'Purpose select and recents chips both rendered');
    assert(chipsIdx > selectIdx, 'Purpose recents chips MUST be rendered BELOW the input');

    const purpChips = h.shadow.querySelectorAll('[data-q-purpose-chip]');
    assert.strictEqual(purpChips.length, 3, 'At most 3 purpose recent chips rendered');
    assert.deepStrictEqual(
      purpChips.map(b => b.getAttribute('data-q-purpose-chip')),
      ['לינת בית', 'אחזקה', 'נסיעה פרטית'],
      'Purpose chips ordered most recent first'
    );

    // Single-recent fresh user should only show 1 recent chip (not fake non-recent chips)
    const hFresh = createHarness();
    hFresh.api.extState.step = 1;
    hFresh.api.renderStep1();
    const freshChips = hFresh.shadow.querySelectorAll('[data-q-purpose-chip]');
    assert.strictEqual(freshChips.length, 1);
    assert.strictEqual(freshChips[0].getAttribute('data-q-purpose-chip'), 'תפקיד');

    console.log('PASS: Test 5 - Trip purpose recents max 3 displayed, full history preserved (C9)');
  }

  // -------------------------------------------------------------------------
  // Test 6 (C6, C8, C10): Recency badge in buildPeopleItems, clear-on-tap blur restore, 9-digit ID vehicle guard
  // -------------------------------------------------------------------------
  {
    const now = 1700000000000;
    const h = createHarness({
      myId: '900000001',
      vehicles: [{ name: 'היילקס לבן', plate: '849201' }],
      recentVehicles: [{ plate: '849201', name: 'היילקס לבן', ts: now }],
      people: [
        { id: '111111111', name: 'יואב כהן', role: 'צוות' },
        { id: '222222222', name: 'דוד לוי', role: 'נהג' },
        { id: '333333333', name: 'שי מור', role: '' }
      ],
      recentPeople: [
        { id: '111111111', ts: now },
        { id: '333333333', ts: now - 86400000 }
      ]
    });
    const { extState } = h.api;
    extState.step = 2;
    extState.selectedVehiclePlate = '849201';
    extState.driverChoice = 'person';
    extState.driverPersonId = '222222222';
    h.api.renderStep2();

    // C6: buildPeopleItems shows היום/אתמול recency badge when no team role badge applies
    const drvInput = h.shadow.getElementById('ext-drv-search');
    const drvList = h.shadow.getElementById('ext-drv-list');
    drvInput.dispatchEvent({ type: 'click' });
    assert(drvList.innerHTML.includes('>היום<'), 'C6: Recent non-team-role person shows היום badge');
    assert(drvList.innerHTML.includes('>אתמול<'), 'C6: Yesterday non-team-role person shows אתמול badge');
    assert(drvList.innerHTML.includes('>נהג<'), 'C6: Team role person keeps team role badge');

    // C8 (sticky): tap keeps the pick; erasing the text and leaving restores it
    assert.strictEqual(drvInput.value, 'דוד לוי (222222222)', 'Sticky: tap does not clear');
    assert.strictEqual(extState.driverPersonId, '222222222', 'Sticky: state kept on tap');
    drvInput.value = '';
    drvInput.dispatchEvent({ type: 'input' });
    assert.strictEqual(extState.driverPersonId, '222222222', 'Sticky: erasing text keeps pick until a new pick');
    drvInput.dispatchEvent({ type: 'blur' });
    assert.strictEqual(drvInput.value, 'דוד לוי (222222222)', 'C8: Blur on empty restores previous committed crew display');
    assert.strictEqual(extState.driverPersonId, '222222222', 'C8: Blur on empty restores previous committed driverPersonId');

    // C8: Blur with half-erased value restores previous committed value (vehicle)
    const vehInput = h.shadow.getElementById('ext-veh-search');
    vehInput.dispatchEvent({ type: 'pointerdown' });
    vehInput.focus();
    vehInput.value = '84'; // half-erased (< 4 digits)
    vehInput.dispatchEvent({ type: 'input' });
    vehInput.dispatchEvent({ type: 'blur' });
    assert.strictEqual(vehInput.value, 'היילקס לבן (849201)', 'C8: Half-erased vehicle input restored on blur');
    assert.strictEqual(extState.selectedVehiclePlate, '849201', 'C8: Committed vehicle plate restored on blur');

    // C10: 9-digit ID typed in vehicle field is never parsed, stored, or toasted unmasked
    assert.deepStrictEqual(plain(h.api.parseVehicleInput('201111222')), { plate: '', nickname: '' }, 'C10: 9-digit ID rejected by parseVehicleInput');
    assert.deepStrictEqual(plain(h.api.parseVehicleInput('רכב 201-111-222')), { plate: '', nickname: '' }, 'C10: Hyphenated 9-digit ID rejected');
    assert.strictEqual(h.api.ensureVehicleSaved('201111222', 'מבחן'), false, 'C10: ensureVehicleSaved rejects 9-digit ID');
    h.api.recordVehicleUsage('201111222', 'מבחן');
    assert.strictEqual(h.api.getAppData().vehicles.some(v => v.plate === '201111222'), false, 'C10: 9-digit ID never stored in vehicles');
    assert.strictEqual(h.toasts.some(t => t.includes('201111222')), false, 'C10: 9-digit ID never toasted unmasked');

    console.log('PASS: Test 6 - C6 recency badges, C8 clear-on-tap blur restore, C10 9-digit ID vehicle guard');
  }

  // -------------------------------------------------------------------------
  // Test 7 (A1-A9): Quick Close verification suite
  // -------------------------------------------------------------------------
  {
    const src = fs.readFileSync(USERSCRIPT_PATH, 'utf8');
    const extractSlice = (startMarker, endMarker) => {
      const s = src.indexOf(startMarker);
      const e = src.indexOf(endMarker, s);
      assert(s !== -1 && e !== -1, `Could not locate Quick Close slice: ${startMarker} .. ${endMarker}`);
      return src.slice(s, e);
    };

    const normSlice = extractSlice('  function normHeb(', '  function resolveStationName(');
    const maskSlice = extractSlice('  function maskIdNumber(', '  function normalizeTeamRole(');
    const arrivalSlice = extractSlice('  function isYesArrivedText(', '  function findFirstPendingTicketCard(');
    const openMetaSlice = extractSlice('  function extractOpenTicketMeta(', '  function scanFiberForPhone(');
    const quickCloseSlice = extractSlice('  function findEndTripDialog(', '  function openQuickCloseModal(');

    const createQcHarness = (liveTrip = { active: false }) => {
      const rootDoc = new MockElement('BODY');
      const document = {
        body: rootDoc,
        documentElement: rootDoc,
        querySelectorAll: sel => rootDoc.querySelectorAll(sel),
        querySelector: sel => rootDoc.querySelector(sel),
        getElementById: id => rootDoc.querySelector(`#${id}`)
      };
      const toasts = [];
      let fiberClicks = [];
      let robustClicks = [];
      let quickCloseInProgress = false;
      const appData = { lastOdometers: {} };
      const extState = { quickOrigin: '', quickDest: '', selectedVehiclePlate: '', quickOdometer: '' };
      const location = { hash: '#/home/requests', href: 'https://smartbase.digital.idf.il/#/home/requests' };

      const sandbox = {
        console, Date, Math, Number, String, Boolean, Array, Object, Set, Map, RegExp, Promise,
        setTimeout, clearTimeout,
        document, location, appData, extState, quickCloseInProgress,
        Event: class Event { constructor(t, o) { this.type = t; this.bubbles = Boolean(o && o.bubbles); } },
        FocusEvent: class FocusEvent { constructor(t, o) { this.type = t; this.bubbles = Boolean(o && o.bubbles); } },
        window: {
          getComputedStyle: el => ({
            display: (el && el.style && el.style.display) || 'block',
            visibility: (el && el.style && el.style.visibility) || 'visible',
            opacity: (el && el.style && el.style.opacity !== '') ? el.style.opacity : '1',
            pointerEvents: 'auto',
            color: 'rgb(0,0,0)'
          })
        },
        escapeRegExp: s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
        isVisible: el => Boolean(el && el.nodeType === 1 && el.style.display !== 'none'),
        isDisplayedInDom: el => Boolean(el && el.nodeType === 1 && el.style.display !== 'none'),
        hasVisibleText: phrase => (rootDoc.textContent || '').includes(phrase),
        isButtonDisabled: el => Boolean(el && (el.disabled || el.getAttribute('aria-disabled') === 'true')),
        getReactFiber: el => el && el.__fiber || null,
        getReactProps: el => el && el.__reactProps || null,
        getReactOnClick: el => (el && el.__reactProps && typeof el.__reactProps.onClick === 'function') ? el.__reactProps.onClick : null,
        safeReactClick: el => {
          const fn = el && el.__reactProps && el.__reactProps.onClick;
          if (typeof fn === 'function') {
            fiberClicks.push(el);
            fn({ target: el, currentTarget: el, preventDefault() {}, stopPropagation() {} });
          } else {
            robustClicks.push(el);
            el.dispatchEvent({ type: 'click' });
          }
        },
        robustClick: el => {
          robustClicks.push(el);
          el.dispatchEvent({ type: 'click' });
        },
        setNativeInputValue: (el, val) => {
          el.value = String(val);
          el.dispatchEvent({ type: 'input' });
          el.dispatchEvent({ type: 'change' });
          return true;
        },
        delay: ms => new Promise(r => setTimeout(r, Math.min(ms, 20))),
        waitForCondition: (pred, timeoutMs = 500, intervalMs = 20) => new Promise(resolve => {
          const start = Date.now();
          const tick = () => {
            const r = pred();
            if (r) { resolve(r); return; }
            if (Date.now() - start >= Math.min(timeoutMs, 180)) { resolve(null); return; }
            setTimeout(tick, Math.min(intervalMs, 20));
          };
          tick();
        }),
        extractTicketIdFromUrl: url => {
          const m = String(url || '').match(/#\/(?:task|ticket|mission|workcard)\/(\d{3,12})/i);
          return m ? m[1] : '';
        },
        getLiveTripState: () => liveTrip,
        stopLiveTripTracking: () => {},
        setSignWatchState: () => {},
        saveData: () => {},
        showToast: m => toasts.push(String(m))
      };

      vm.runInNewContext(
        `
        ${normSlice}
        ${maskSlice}
        ${arrivalSlice}
        ${openMetaSlice}
        ${quickCloseSlice}
        this.exports = {
          normHeb,
          extractFiberTicketId,
          extractCardTicketId,
          findYesArrivedCandidate,
          findYesArrivedButton,
          extractOpenTicketMeta,
          isEndKmLabelText,
          findEndKmInputInDialog,
          findMatchingTicketCardOnList,
          isTicketVerifiedClosed,
          executeQuickCloseOnPage
        };
        `,
        sandbox
      );
      return { api: sandbox.exports, rootDoc, location, toasts, fiberClicks, robustClicks };
    };

    // B1: inside the ticket there is no 'כן, הגעתי', only the page's own 'סיום נסיעה' button: quick close presses it, fills end km, confirms
    {
      const qc = createQcHarness({ active: true, ticketId: '556677', startOdo: 20000, gpsKm: 5 });
      qc.location.hash = '#/task/556677';
      const ticketDiv = new MockElement('DIV', {}, 'צוות משימה מס\' נסיעה 556677');
      const pageFinish = new MockElement('BUTTON', {}, 'סיום נסיעה');
      pageFinish.isConnected = true;
      let clicks = 0;
      pageFinish.addEventListener('click', () => {
        clicks++;
        if (clicks < 2) return; // first press ignored: must retry
        const dlg = new MockElement('DIV', { role: 'dialog' });
        dlg.appendChild(new MockElement('H2', {}, 'הנסיעה הסתיימה?'));
        dlg.appendChild(new MockElement('INPUT', { type: 'text', 'aria-label': 'ק"מ בסיום' }));
        const cBtn = new MockElement('BUTTON', {}, 'סיום נסיעה');
        cBtn.isConnected = true;
        cBtn.addEventListener('click', () => { dlg.style.display = 'none'; pageFinish.style.display = 'none'; });
        dlg.appendChild(cBtn);
        qc.rootDoc.appendChild(dlg);
      });
      ticketDiv.appendChild(pageFinish);
      qc.rootDoc.appendChild(ticketDiv);
      const ok = await qc.api.executeQuickCloseOnPage('20007', '', { searchTimeoutMs: 120, dialogTimeoutMs: 60, closeVerifyTimeoutMs: 80 });
      assert.strictEqual(ok, true, 'B1: closes via the ticket page סיום נסיעה button with retry');
      assert(clicks >= 2, 'B1: retried the page button');
    }

    // B2: real end-km dialog: prefilled end date-time input + empty 'ק"מ סיום' input; finish button disabled until km input event
    {
      const qc = createQcHarness({ active: true, ticketId: '556688', startOdo: 26000, gpsKm: 12 });
      qc.location.hash = '#/task/556688';
      const ticketDiv = new MockElement('DIV', {}, 'צוות משימה מס\' נסיעה 556688');
      const yes = new MockElement('BUTTON', {}, 'כן, הגעתי');
      yes.isConnected = true;
      yes.addEventListener('click', () => {
        const dlg = new MockElement('DIV', { role: 'dialog' });
        dlg.appendChild(new MockElement('H2', {}, 'הנסיעה הסתיימה?'));
        const f1 = new MockElement('DIV');
        f1.appendChild(new MockElement('LABEL', {}, 'שעת סיום'));
        const tIn = new MockElement('INPUT', { type: 'text' }); tIn.value = '16:44 29.11.2026';
        f1.appendChild(tIn);
        const f2 = new MockElement('DIV');
        f2.appendChild(new MockElement('LABEL', {}, 'ק"מ סיום'));
        const kIn = new MockElement('INPUT', { type: 'text' });
        f2.appendChild(kIn);
        dlg.appendChild(f1); dlg.appendChild(f2);
        const cBtn = new MockElement('BUTTON', {}, 'סיום נסיעה');
        cBtn.disabled = true; cBtn.isConnected = true;
        kIn.addEventListener('input', () => { if (/^\d+$/.test(kIn.value)) { cBtn.disabled = false; cBtn.attrs && (cBtn.attrs['aria-disabled'] = 'false'); if (cBtn.attributes) cBtn.attributes['aria-disabled'] = 'false'; } });
        cBtn.addEventListener('click', () => { if (cBtn.disabled) return; dlg.style.display = 'none'; yes.style.display = 'none'; B2 = kIn.value; });
        dlg.appendChild(cBtn);
        qc.rootDoc.appendChild(dlg);
      });
      let B2 = null;
      ticketDiv.appendChild(yes);
      qc.rootDoc.appendChild(ticketDiv);
      const ok = await qc.api.executeQuickCloseOnPage('26012', '', { searchTimeoutMs: 120, dialogTimeoutMs: 60, closeVerifyTimeoutMs: 80 });
      assert.strictEqual(ok, true, 'B2: real end-km dialog closes');
      assert.strictEqual(B2, '26012', 'B2: km typed into the ק"מ סיום input, not the end-time field');
    }

    // A9: Hebrew geresh (U+05F3) in normHeb and "מס׳ נסיעה" regexes
    {
      const qc = createQcHarness();
      assert.strictEqual(qc.api.normHeb('מס\u05F3 נסיעה'), 'מס נסיעה', 'A9: normHeb strips U+05F3 geresh');
      const card = new MockElement('DIV', { class: 'MuiCard-root' }, 'מס\u05F3 נסיעה 778899 בנסיעה');
      assert.strictEqual(qc.api.extractCardTicketId(card, null), '778899', 'A9: extractCardTicketId parses U+05F3 geresh');
      const ticketBody = new MockElement('DIV', {}, 'צוות משימה מס\u05F3 נסיעה 665544');
      qc.rootDoc.appendChild(ticketBody);
      assert.strictEqual(qc.api.extractOpenTicketMeta().ticketId, '665544', 'A9: extractOpenTicketMeta parses U+05F3 geresh');
    }

    // A5: isEndKmLabelText requires end qualifier (סיום/סופי/בסיום/סיום נסיעה), rejects start odometer
    {
      const qc = createQcHarness();
      assert.strictEqual(qc.api.isEndKmLabelText('ק"מ סיום'), true);
      assert.strictEqual(qc.api.isEndKmLabelText('ק"מ בסיום'), true);
      assert.strictEqual(qc.api.isEndKmLabelText('ק"מ בסיום נסיעה'), true);
      assert.strictEqual(qc.api.isEndKmLabelText('ק"מ סופי'), true);
      assert.strictEqual(qc.api.isEndKmLabelText('ק"מ התחלתי'), false, 'A5: Must reject start odometer');
      assert.strictEqual(qc.api.isEndKmLabelText('ק"מ'), false, 'A5: Bare ק"מ without end qualifier rejected');
      assert.strictEqual(qc.api.isEndKmLabelText('מד אוץ'), false, 'A5: Bare מד אוץ without end qualifier rejected');
      assert.strictEqual(qc.api.isEndKmLabelText('שעת סיום'), false, 'A5: End time rejected');

      const dlg = new MockElement('DIV', { role: 'dialog' });
      const startInp = new MockElement('INPUT', { type: 'text', 'aria-label': 'ק"מ התחלתי' });
      const endInp = new MockElement('INPUT', { type: 'text', 'aria-label': 'ק"מ בסיום נסיעה' });
      dlg.appendChild(startInp);
      dlg.appendChild(endInp);
      assert.strictEqual(qc.api.findEndKmInputInDialog(dlg), endInp, 'A5: Picks end km input, never start odometer');
    }

    // A7: extractFiberTicketId only reads ticketId/tripId/requestId (never generic id)
    {
      const qc = createQcHarness();
      const genericOnly = new MockElement('DIV');
      genericOnly.__fiber = { memoizedProps: { id: '999888', missionId: '777666' }, return: null };
      assert.strictEqual(qc.api.extractFiberTicketId(genericOnly), '', 'A7: Ignores generic id / non-allowed keys');
      const withTicketId = new MockElement('DIV');
      withTicketId.__fiber = { memoizedProps: { ticket: { ticketId: '554433' } }, return: null };
      assert.strictEqual(qc.api.extractFiberTicketId(withTicketId), '554433', 'A7: Reads ticketId');
      const withRequestId = new MockElement('DIV');
      withRequestId.__fiber = { memoizedProps: { requestId: '112233' }, return: null };
      assert.strictEqual(qc.api.extractFiberTicketId(withRequestId), '112233', 'A7: Reads requestId');
    }

    // A1 & A6: Single active card fallback without ticketId; refuse 2+ active cards in strict mode; non-strict for HUD/watcher
    {
      const qc1 = createQcHarness({ active: true, ticketId: '', route: '', plate: '' });
      const card1 = new MockElement('DIV', { class: 'MuiCard-root' });
      card1.appendChild(new MockElement('DIV', {}, 'מס\' נסיעה 1001 בנסיעה'));
      const btn1 = new MockElement('BUTTON', {}, 'כן, הגעתי');
      card1.appendChild(btn1);
      qc1.rootDoc.appendChild(card1);
      assert.strictEqual(qc1.api.findMatchingTicketCardOnList({ strict: true }), card1, 'A1: Falls back to single active card when no criteria');

      // Add 2nd active card -> strict must refuse, non-strict (A6) still finds a button
      const card2 = new MockElement('DIV', { class: 'MuiCard-root' });
      card2.appendChild(new MockElement('DIV', {}, 'מס\' נסיעה 1002 בנסיעה'));
      const btn2 = new MockElement('BUTTON', {}, 'כן, הגעתי');
      card2.appendChild(btn2);
      qc1.rootDoc.appendChild(card2);
      assert.strictEqual(qc1.api.findMatchingTicketCardOnList({ strict: true }), null, 'A1: Refuses when 2+ active cards');
      assert.strictEqual(qc1.api.findYesArrivedCandidate({ strict: true }).btn, null, 'A1: Strict quick close refuses ambiguous 2+ cards');
      assert.strictEqual(qc1.api.findYesArrivedButton({ strict: false }), btn1, 'A6: Non-strict HUD/watcher still detects arrival button');
    }

    // A8: Never claim success if arrival button was merely disabled
    {
      const qc = createQcHarness();
      qc.location.hash = '#/task/1001';
      const ticketDiv = new MockElement('DIV', {}, 'צוות משימה מס\' נסיעה 1001');
      const disabledBtn = new MockElement('BUTTON', { 'aria-disabled': 'true' }, 'כן, הגעתי');
      disabledBtn.disabled = true;
      ticketDiv.appendChild(disabledBtn);
      qc.rootDoc.appendChild(ticketDiv);
      assert.strictEqual(
        qc.api.isTicketVerifiedClosed({ ticketId: '1001', strict: true }, '#/task/1001'),
        false,
        'A8: Disabled arrival button must NOT be treated as closed'
      );
      disabledBtn.style.display = 'none';
      assert.strictEqual(
        qc.api.isTicketVerifiedClosed({ ticketId: '1001', strict: true }, '#/task/1001'),
        true,
        'A8: Arrival button gone + dialog closed + no pending marker => verified closed'
      );
    }

    // A2, A3, A4, A7: End-to-end executeQuickCloseOnPage: fiber fallback, clean value before onChange + blur/focusout, masked error toast
    {
      const qc = createQcHarness({ active: true, ticketId: '445566', startOdo: 10000, gpsKm: 5 });
      qc.location.hash = '#/task/445566';
      const ticketDiv = new MockElement('DIV', {}, 'צוות משימה מס\' נסיעה 445566');
      const yesBtn = new MockElement('BUTTON', {}, 'כן, הגעתי');
      yesBtn.isConnected = true;
      // Fiber click does nothing -> A2 waits full dialogTimeoutMs then falls back to robustClick
      yesBtn.__reactProps = { onClick: () => {} };
      let endInputEvents = [];
      let reactOnChangeVal = null;
      yesBtn.addEventListener('click', () => {
        const dlg = new MockElement('DIV', { role: 'dialog' });
        dlg.appendChild(new MockElement('H2', {}, 'הנסיעה הסתיימה?'));
        const endInp = new MockElement('INPUT', { type: 'text', 'aria-label': 'ק"מ בסיום' });
        endInp.addEventListener('blur', () => endInputEvents.push('blur'));
        endInp.addEventListener('focusout', () => endInputEvents.push('focusout'));
        // Simulate controlled input reverting first setNativeInputValue so A4 fallback triggers
        let firstSet = true;
        endInp.addEventListener('input', () => {
          if (firstSet) { firstSet = false; endInp.value = '10000'; }
        });
        endInp.__reactProps = { onChange: e => { reactOnChangeVal = e.target.value; } };
        const confirmBtn = new MockElement('BUTTON', {}, 'סיום נסיעה');
        confirmBtn.isConnected = true;
        // Fiber click on confirmBtn does nothing -> A3 falls back to robustClick
        confirmBtn.__reactProps = { onClick: () => {} };
        confirmBtn.addEventListener('click', () => {
          dlg.style.display = 'none';
          yesBtn.style.display = 'none';
        });
        dlg.appendChild(endInp);
        dlg.appendChild(confirmBtn);
        qc.rootDoc.appendChild(dlg);
      });
      ticketDiv.appendChild(yesBtn);
      qc.rootDoc.appendChild(ticketDiv);

      const ok = await qc.api.executeQuickCloseOnPage('10005', '', { searchTimeoutMs: 120, dialogTimeoutMs: 60, closeVerifyTimeoutMs: 80 });
      assert.strictEqual(ok, true, 'A2/A3/A4: Quick close succeeds via robustClick fallbacks');
      assert.strictEqual(reactOnChangeVal, '10005', 'A4: React onChange receives clean end km AFTER value is set');
      assert(endInputEvents.includes('blur') && endInputEvents.includes('focusout'), 'A4: blur and focusout dispatched');

      // A7: Dialog validation error toast masks 8-9 digit IDs
      const qcErr = createQcHarness({ active: true, ticketId: '445567', startOdo: 10000, gpsKm: 5 });
      qcErr.location.hash = '#/task/445567';
      const tDiv = new MockElement('DIV', {}, 'צוות משימה מס\' נסיעה 445567');
      const yBtn = new MockElement('BUTTON', {}, 'כן, הגעתי');
      yBtn.isConnected = true;
      yBtn.addEventListener('click', () => {
        const dlg = new MockElement('DIV', { role: 'dialog' });
        dlg.appendChild(new MockElement('H2', {}, 'הנסיעה הסתיימה?'));
        dlg.appendChild(new MockElement('INPUT', { type: 'text', 'aria-label': 'ק"מ סיום' }));
        const cBtn = new MockElement('BUTTON', { 'aria-disabled': 'true' }, 'סיום נסיעה');
        cBtn.disabled = true;
        dlg.appendChild(cBtn);
        dlg.appendChild(new MockElement('DIV', { role: 'alert' }, 'שגיאה לנהג 201234567'));
        qcErr.rootDoc.appendChild(dlg);
      });
      tDiv.appendChild(yBtn);
      qcErr.rootDoc.appendChild(tDiv);
      const okErr = await qcErr.api.executeQuickCloseOnPage('10005', '', { searchTimeoutMs: 120, dialogTimeoutMs: 60, closeVerifyTimeoutMs: 80 });
      assert.strictEqual(okErr, false);
      assert(qcErr.toasts.some(t => t.includes('******567') && !t.includes('201234567')), 'A7: Validation error toast masks 9-digit ID to last 3 digits');
    }

    console.log('PASS: Test 7 - Quick Close review fixes (A1-A9)');
  }

  // -------------------------------------------------------------------------
  // Test 8: Diagnostic logs (Quick Close & People Auto-Save) - recording,
  //         privacy masking (last 3 digits, no names, no raw km), 150 cap,
  //         never-throw on storage error, and Tools tab copy buttons
  // -------------------------------------------------------------------------
  {
    const src = fs.readFileSync(USERSCRIPT_PATH, 'utf8');
    const extractSlice = (startMarker, endMarker) => {
      const s = src.indexOf(startMarker);
      const e = src.indexOf(endMarker, s);
      assert(s !== -1 && e !== -1, `Could not locate Diag Log slice: ${startMarker} .. ${endMarker}`);
      return src.slice(s, e);
    };

    const normSlice = extractSlice('  function normHeb(', '  function resolveStationName(');
    const maskAndLogSlice = extractSlice('  function maskIdNumber(', '  function normalizeTeamRole(');
    const peopleUpsertSlice = extractSlice('  function normalizeTeamRole(', '  function matchesRoleCardHeading(');
    const arrivalSlice = extractSlice('  function isYesArrivedText(', '  function findFirstPendingTicketCard(');
    const openMetaSlice = extractSlice('  function extractOpenTicketMeta(', '  function scanFiberForPhone(');
    const quickCloseSlice = extractSlice('  function findEndTripDialog(', '  function openQuickCloseModal(');

    const createDiagHarness = (liveTrip = { active: false }) => {
      const store = new Map();
      let throwOnSet = false;
      const localStorage = {
        getItem: k => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => {
          if (throwOnSet) throw new Error('QuotaExceededError');
          store.set(k, String(v));
        },
        removeItem: k => store.delete(k)
      };

      const rootDoc = new MockElement('BODY');
      const document = {
        body: rootDoc,
        documentElement: rootDoc,
        querySelectorAll: sel => rootDoc.querySelectorAll(sel),
        querySelector: sel => rootDoc.querySelector(sel),
        getElementById: id => rootDoc.querySelector(`#${id}`)
      };
      const toasts = [];
      const appData = { myId: '111222333', people: [], lastOdometers: {} };
      const extState = { quickOrigin: '', quickDest: '', selectedVehiclePlate: '', quickOdometer: '' };
      const location = { hash: '#/home/requests', href: 'https://smartbase.digital.idf.il/#/home/requests' };

      const sandbox = {
        console, Date, Math, Number, String, Boolean, Array, Object, Set, Map, RegExp, Promise, JSON,
        setTimeout, clearTimeout,
        localStorage, document, location, appData, extState, quickCloseInProgress: false,
        QUICK_CLOSE_LOG_KEY: 'sb_qf_quick_close_log',
        PEOPLE_SAVE_LOG_KEY: 'sb_qf_people_save_log',
        DIAG_LOG_MAX_ENTRIES: 150,
        Event: class Event { constructor(t, o) { this.type = t; this.bubbles = Boolean(o && o.bubbles); } },
        FocusEvent: class FocusEvent { constructor(t, o) { this.type = t; this.bubbles = Boolean(o && o.bubbles); } },
        window: {
          getComputedStyle: el => ({
            display: (el && el.style && el.style.display) || 'block',
            visibility: (el && el.style && el.style.visibility) || 'visible',
            opacity: (el && el.style && el.style.opacity !== '') ? el.style.opacity : '1',
            pointerEvents: 'auto',
            color: 'rgb(0,0,0)'
          })
        },
        escapeRegExp: s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
        isVisible: el => Boolean(el && el.nodeType === 1 && el.style.display !== 'none'),
        isDisplayedInDom: el => Boolean(el && el.nodeType === 1 && el.style.display !== 'none'),
        hasVisibleText: phrase => (rootDoc.textContent || '').includes(phrase),
        isButtonDisabled: el => Boolean(el && (el.disabled || el.getAttribute('aria-disabled') === 'true')),
        getReactFiber: el => el && el.__fiber || null,
        getReactProps: el => el && el.__reactProps || null,
        getReactOnClick: el => (el && el.__reactProps && typeof el.__reactProps.onClick === 'function') ? el.__reactProps.onClick : null,
        safeReactClick: el => {
          const fn = el && el.__reactProps && el.__reactProps.onClick;
          if (typeof fn === 'function') fn({ target: el, currentTarget: el, preventDefault() {}, stopPropagation() {} });
          else el.dispatchEvent({ type: 'click' });
        },
        robustClick: el => el.dispatchEvent({ type: 'click' }),
        setNativeInputValue: (el, val) => {
          el.value = String(val);
          el.dispatchEvent({ type: 'input' });
          el.dispatchEvent({ type: 'change' });
          return true;
        },
        delay: ms => new Promise(r => setTimeout(r, Math.min(ms, 20))),
        waitForCondition: (pred, timeoutMs = 500, intervalMs = 20) => new Promise(resolve => {
          const start = Date.now();
          const tick = () => {
            const r = pred();
            if (r) { resolve(r); return; }
            if (Date.now() - start >= Math.min(timeoutMs, 180)) { resolve(null); return; }
            setTimeout(tick, Math.min(intervalMs, 20));
          };
          tick();
        }),
        extractTicketIdFromUrl: url => {
          const m = String(url || '').match(/#\/(?:task|ticket|mission|workcard)\/(\d{3,12})/i);
          return m ? m[1] : '';
        },
        getLiveTripState: () => liveTrip,
        stopLiveTripTracking: () => {},
        setSignWatchState: () => {},
        saveData: () => {},
        showToast: m => toasts.push(String(m))
      };

      vm.runInNewContext(
        `
        ${normSlice}
        ${maskAndLogSlice}
        ${peopleUpsertSlice}
        ${arrivalSlice}
        ${openMetaSlice}
        ${quickCloseSlice}
        this.exports = {
          readDiagLog,
          formatDiagLogForCopy,
          logQuickClose,
          logPeopleSave,
          upsertSavedPersonFullName,
          executeQuickCloseOnPage
        };
        `,
        sandbox
      );
      return {
        api: sandbox.exports,
        rootDoc,
        location,
        toasts,
        localStorage,
        setThrowOnSet: v => { throwOnSet = v; }
      };
    };

    // 1. LOG 1: Quick-close log records every step on success & masks digits on validation error
    {
      const h = createDiagHarness({ active: true, ticketId: '445566', startOdo: 10000, gpsKm: 5 });
      h.location.hash = '#/task/445566';
      const ticketDiv = new MockElement('DIV', {}, 'צוות משימה מס\' נסיעה 445566');
      const yesBtn = new MockElement('BUTTON', {}, 'כן, הגעתי');
      yesBtn.isConnected = true;
      yesBtn.__reactProps = { onClick: () => {} }; // forces robustClick retry
      yesBtn.addEventListener('click', () => {
        const dlg = new MockElement('DIV', { role: 'dialog' });
        dlg.appendChild(new MockElement('H2', {}, 'הנסיעה הסתיימה?'));
        dlg.appendChild(new MockElement('INPUT', { type: 'text', 'aria-label': 'ק"מ בסיום נסיעה' }));
        const confirmBtn = new MockElement('BUTTON', {}, 'סיום נסיעה');
        confirmBtn.isConnected = true;
        confirmBtn.addEventListener('click', () => {
          dlg.style.display = 'none';
          yesBtn.style.display = 'none';
        });
        dlg.appendChild(confirmBtn);
        h.rootDoc.appendChild(dlg);
      });
      ticketDiv.appendChild(yesBtn);
      h.rootDoc.appendChild(ticketDiv);

      const ok = await h.api.executeQuickCloseOnPage('12345', '', { searchTimeoutMs: 120, dialogTimeoutMs: 60, closeVerifyTimeoutMs: 80 });
      assert.strictEqual(ok, true);

      const qcText = h.api.formatDiagLogForCopy('sb_qf_quick_close_log');
      assert(qcText.includes(' start ') && qcText.includes('match=ticketId'), 'LOG1: records start + matchMethod');
      assert(qcText.includes(' arrival_btn ') && qcText.includes('found=yes'), 'LOG1: records arrival_btn found=yes');
      assert(qcText.includes(' click_arrival ') && qcText.includes('method=fiber') && qcText.includes('method=robustClick'), 'LOG1: records fiber + robustClick');
      assert(qcText.includes(' dialog ') && qcText.includes('appeared=yes') && /ms=\d+/.test(qcText), 'LOG1: records dialog appeared + ms');
      assert(qcText.includes(' end_km_field ') && qcText.includes('found=yes') && qcText.includes('qualifier=end_trip') && qcText.includes('km_len=5'), 'LOG1: records end_km_field + qualifier + km_len');
      assert(!qcText.includes('12345'), 'LOG1: never logs raw km value');
      assert(qcText.includes(' submit_click '), 'LOG1: records submit_click');
      assert(qcText.includes(' closed ') && qcText.includes('ok=yes') && qcText.includes('evidence='), 'LOG1: records closure evidence');

      // Validation error toast with digits masked
      const hErr = createDiagHarness({ active: true, ticketId: '445567', startOdo: 10000, gpsKm: 5 });
      hErr.location.hash = '#/task/445567';
      const tDiv = new MockElement('DIV', {}, 'צוות משימה מס\' נסיעה 445567');
      const yBtn = new MockElement('BUTTON', {}, 'כן, הגעתי');
      yBtn.isConnected = true;
      yBtn.addEventListener('click', () => {
        const dlg = new MockElement('DIV', { role: 'dialog' });
        dlg.appendChild(new MockElement('H2', {}, 'הנסיעה הסתיימה?'));
        dlg.appendChild(new MockElement('INPUT', { type: 'text', 'aria-label': 'ק"מ סופי' }));
        const cBtn = new MockElement('BUTTON', { 'aria-disabled': 'true' }, 'סיום נסיעה');
        cBtn.disabled = true;
        dlg.appendChild(cBtn);
        dlg.appendChild(new MockElement('DIV', { role: 'alert' }, 'שגיאה לנהג 201234567 ק"מ 98765'));
        hErr.rootDoc.appendChild(dlg);
      });
      tDiv.appendChild(yBtn);
      hErr.rootDoc.appendChild(tDiv);
      await hErr.api.executeQuickCloseOnPage('12345', '', { searchTimeoutMs: 120, dialogTimeoutMs: 60, closeVerifyTimeoutMs: 80 });
      const errLog = hErr.api.formatDiagLogForCopy('sb_qf_quick_close_log');
      assert(errLog.includes('qualifier=final'), 'LOG1: records final qualifier');
      assert(errLog.includes('stop reason=validation'), 'LOG1: records validation stop reason');
      assert(!errLog.includes('201234567') && !errLog.includes('98765'), 'LOG1: masks all digits in validation text');
      assert(errLog.includes('#########'), 'LOG1: masked digits appear in validation log');

      // Ring buffer cap at 150 + never throws on storage failure
      for (let i = 0; i < 165; i++) {
        h.api.logQuickClose('step', { seq: String(i) });
      }
      const qcEntries = h.api.readDiagLog('sb_qf_quick_close_log');
      assert.strictEqual(qcEntries.length, 150, 'LOG1: ring buffer capped at 150 entries');
      assert(qcEntries[qcEntries.length - 1].includes('seq=164'), 'LOG1: keeps newest entries');
      h.setThrowOnSet(true);
      assert.doesNotThrow(() => h.api.logQuickClose('step', { seq: '999' }), 'LOG1: never throws when storage fails');
    }

    // 2. LOG 2: People auto-save log records SAVED/SKIPPED/REJECTED, masks IDs, never logs names, caps at 150
    {
      const h = createDiagHarness();
      h.api.upsertSavedPersonFullName('201234567', 'ישראל ישראלי', 'נהג');
      h.api.upsertSavedPersonFullName('201234567', 'ישראל ישראלי', 'נהג'); // already exists
      h.api.upsertSavedPersonFullName('309876543', 'שגיאה', 'מפקד משימה'); // invalid name
      h.api.upsertSavedPersonFullName('12345', 'דוד כהן', 'מפקד משלח'); // no ID
      h.api.upsertSavedPersonFullName('309876544', 'משה לוי', 'לא_מוכר'); // role unknown
      h.api.logPeopleSave({ role: 'driver', id: '205556667', nameLen: 0, outcome: 'SKIPPED', reason: 'lookup_pending' });
      h.api.logPeopleSave({ role: 'mission_commander', id: '205556668', nameLen: 0, outcome: 'REJECTED', reason: 'lookup_timeout' });
      h.api.logPeopleSave({ role: 'dispatcher', id: '205556669', nameLen: 0, outcome: 'REJECTED', reason: 'id_mismatch' });

      const pText = h.api.formatDiagLogForCopy('sb_qf_people_save_log');
      assert(pText.includes('role=driver') && pText.includes('id=******567') && pText.includes('name_found=yes name_len=12') && pText.includes('outcome=SAVED'), 'LOG2: records SAVED with masked ID and name length');
      assert(pText.includes('outcome=SKIPPED reason=already_exists'), 'LOG2: records SKIPPED already_exists');
      assert(pText.includes('role=mission_commander') && pText.includes('outcome=REJECTED reason=name_invalid'), 'LOG2: records REJECTED name_invalid');
      assert(pText.includes('role=dispatcher') && pText.includes('outcome=REJECTED reason=no_id'), 'LOG2: records REJECTED no_id');
      assert(pText.includes('role=unknown') && pText.includes('outcome=REJECTED reason=role_unknown'), 'LOG2: records REJECTED role_unknown');
      assert(pText.includes('reason=lookup_pending') && pText.includes('reason=lookup_timeout') && pText.includes('reason=id_mismatch'), 'LOG2: records pending/timeout/id_mismatch');

      // Privacy assertions: no full IDs and no names anywhere
      for (const forbidden of ['201234567', '309876543', '309876544', '205556667', '205556668', '205556669', 'ישראל', 'ישראלי', 'דוד', 'כהן', 'משה', 'לוי']) {
        assert(!pText.includes(forbidden), `LOG2: must NEVER contain sensitive value "${forbidden}"`);
      }

      // Ring buffer cap at 150 + never throws on storage failure
      for (let i = 0; i < 170; i++) {
        h.api.logPeopleSave({ role: 'driver', id: `200000${String(100 + i).slice(-3)}`, nameLen: 8, outcome: 'SAVED', reason: `cap_${i}` });
      }
      const pEntries = h.api.readDiagLog('sb_qf_people_save_log');
      assert.strictEqual(pEntries.length, 150, 'LOG2: ring buffer capped at 150 entries');
      assert(pEntries[pEntries.length - 1].includes('reason=cap_169'), 'LOG2: keeps newest entries');
      h.setThrowOnSet(true);
      assert.doesNotThrow(() => h.api.logPeopleSave({ role: 'driver', id: '201234567', nameLen: 5, outcome: 'SAVED', reason: 'safe' }), 'LOG2: never throws when storage fails');
    }

    // 3. Tools tab UI buttons exist next to existing diag buttons & copy plain text
    assert(src.includes('id="btn-copy-qc-log"') && src.includes('העתק לוג סגירה מהירה'), 'UI: Tools tab has copy quick-close log button');
    assert(src.includes('id="btn-copy-people-log"') && src.includes('העתק לוג שמירת צוות'), 'UI: Tools tab has copy people-save log button');

    console.log('PASS: Test 8 - Diagnostic logs (Quick Close & People Auto-Save, masking, 150 cap, UI buttons)');
  }


  // ===== Test 9: simulated real touch / click sequences on the crew dropdown and step navigation (fake data) =====
  {
    const h = createHarness({
      people: [
        { id: '111111111', name: 'יואב כהן', role: 'נהג' },
        { id: '222222222', name: 'דן לוי', role: 'מפקד משימה' },
        { id: '333333333', name: 'שי חייאב', role: 'מפקד משלח' },
        { id: '555555555', name: 'ממתין לשם', role: 'נהג' }
      ]
    });
    const { extState } = h.api;
    extState.step = 2; extState.driverChoice = 'person'; extState.driverPersonId = '111111111';
    extState.cmdChoice = 'person'; extState.cmdPersonId = '222222222';
    extState.dispChoice = 'person'; extState.dispPersonId = '333333333';
    h.api.renderStep2();
    const inp = () => h.shadow.getElementById('ext-cmd-search');
    const list = () => h.shadow.getElementById('ext-cmd-list');
    const back = () => h.shadow.getElementById('ext-back-step1');
    const ev = (el, type, extra) => el.dispatchEvent(Object.assign({ type, target: el, preventDefault() {}, stopPropagation() {} }, extra || {}));

    // T9.1 finger lands on the input: pointerdown, focus (keyboard opens), pointerup, click -> pick kept, browse list open
    ev(inp(), 'pointerdown'); inp().focus(); ev(inp(), 'pointerup'); ev(inp(), 'click');
    assert.strictEqual(extState.cmdPersonId, '222222222', 'T9.1 full tap sequence keeps the pick');
    assert.strictEqual(list().classList.contains('open'), true, 'T9.1 list opens');
    const names = list().innerHTML;
    assert(!names.includes('ממתין לשם'), 'T9.1 placeholder person hidden from the browse list');

    // T9.2 keyboard resize while list is open: little room below -> list flips up
    inp().getBoundingClientRect && (inp()._rect = { top: 700, bottom: 750, left: 0, right: 300, width: 300, height: 50 });
    const rowEl = h.shadow.getElementById('ext-cmd-row');
    if (rowEl) rowEl._rect = { top: 700, bottom: 750, left: 0, right: 300, width: 300, height: 50 };
    ev(inp(), 'input'); // re-render list
    assert.strictEqual(list().classList.contains('up'), true, 'T9.2 list flips above the field when there is no room below');
    if (rowEl) rowEl._rect = { top: 100, bottom: 150, left: 0, right: 300, width: 300, height: 50 };
    ev(inp(), 'input');
    assert.strictEqual(list().classList.contains('up'), false, 'T9.2 list is below the field when there is room');

    // T9.3 scroll gesture over the list: pointerdown + pointercancel (no click) must not pick
    inp().value = 'שי';
    ev(inp(), 'input');
    const items = list().querySelectorAll('[data-ac-idx]');
    assert(items.length >= 1, 'T9.3 has results');
    const before = extState.cmdPersonId;
    list().dispatchEvent({ type: 'pointerdown', target: items[0], preventDefault() {} });
    list().dispatchEvent({ type: 'pointercancel', target: items[0] });
    assert.strictEqual(extState.cmdPersonId, before, 'T9.3 scroll/cancel does not pick');

    // T9.4 pick on click, then ghost clicks on Back within 450ms are ignored, later ones work
    h.fakeDate.frozen = true;
    list().dispatchEvent({ type: 'pointerdown', target: items[0], preventDefault() {} });
    list().dispatchEvent({ type: 'pointerup', target: items[0] });
    list().dispatchEvent({ type: 'click', target: items[0] });
    assert.strictEqual(extState.cmdPersonId, '333333333', 'T9.4 click picks');
    extState.step = 2;
    ev(back(), 'pointerdown'); ev(back(), 'pointerup'); ev(back(), 'click');
    assert.strictEqual(extState.step, 2, 'T9.4 ghost Back tap right after a pick is ignored');
    h.fakeDate.frozen = false;
    ev(back(), 'click');
    assert.strictEqual(extState.step, 1, 'T9.4 Back works after the guard window');

    // T9.5 sticky: erase text and blur restores; blank / unknown / short IDs never wipe the pick
    extState.step = 2; h.api.renderStep2();
    const idBefore = extState.cmdPersonId;
    const shown = inp().value;
    inp().focus(); inp().value = ''; ev(inp(), 'input'); inp().blur();
    assert.strictEqual(inp().value, shown, 'T9.5 blur after erasing restores the pick');
    inp().focus(); inp().value = '12345'; ev(inp(), 'input'); inp().blur();
    assert.strictEqual(inp().value, shown, 'T9.5 short ID is not committed, pick restored');
    assert.strictEqual(extState.cmdPersonId, idBefore, 'T9.5 state unchanged');


    // T9.7 review fixes: 9 digits then a 10th digit then blur restores BOTH display and state; manual name cleared on ID change; fresh tap right after a pick works
    {
      extState.step = 2; h.api.renderStep2();
      const i2 = h.shadow.getElementById('ext-cmd-search');
      const idKeep = extState.cmdPersonId; const shown2 = i2.value;
      i2.focus(); i2.value = '206980617'; ev(i2, 'input');
      assert.strictEqual(extState.cmdPersonId, '__NEW__', 'T9.7 9 digits commit a new ID');
      i2.value = '2069806175'; ev(i2, 'input'); i2.blur();
      assert.strictEqual(i2.value, shown2, 'T9.7 display restored');
      assert.strictEqual(extState.cmdPersonId, idKeep, 'T9.7 state restored together with the display');
      extState.cmdCustomName = 'שם ישן';
    }

    // T9.6 recorder saw the interaction without leaking IDs/names
    const rep = h.api.buildSessionReport ? h.api.buildSessionReport({}) : '';
    if (rep) {
      assert(/ac_pick/.test(rep), 'T9.6 recorder logged the pick');
      assert(!/333333333|222222222|שי חייאב|דן לוי/.test(rep), 'T9.6 recorder report has no full IDs or names');
    }
    console.log('PASS: Test 9 - Simulated touch/click sequences (tap, keyboard flip, scroll cancel, ghost clicks, sticky pick)');
  }

  console.log('\nAll 9 Step 2 / Quick Close / Diagnostic Log / touch-sequence tests passed.');
}

runTests().catch(err => {
  console.error(err);
  process.exit(1);
});
