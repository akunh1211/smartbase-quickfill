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
    now: () => {
      nowTs += 1000;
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

  const script = `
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

function runTests() {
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
    assert.strictEqual(h.shadow.getElementById('ext-veh-clr'), null);
    assert.strictEqual(h.shadow.getElementById('ext-drv-clr'), null);
    assert.strictEqual(h.shadow.getElementById('ext-cmd-clr'), null);
    assert.strictEqual(h.shadow.getElementById('ext-disp-clr'), null);

    // Vehicle initially displays '703134'
    const vehInput = h.shadow.getElementById('ext-veh-search');
    const vehList = h.shadow.getElementById('ext-veh-list');
    assert.strictEqual(vehInput.value, '703134');

    // Tapping the vehicle row clears '703134' and opens autocomplete with saved vehicles
    vehInput.dispatchEvent({ type: 'pointerdown' });
    vehInput.focus();
    assert.strictEqual(vehInput.value, '', 'Tapping vehicle row clears value');
    assert.strictEqual(extState.selectedVehiclePlate, '', 'Tapping vehicle row clears selectedVehiclePlate');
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
      inp.dispatchEvent({ type: 'click' });
      assert.strictEqual(inp.value, '', `Tapping ${c.inputId} clears it`);
      assert.strictEqual(extState[c.stateKey], '', `Tapping ${c.inputId} clears ${c.stateKey}`);
      assert.strictEqual(list.classList.contains('open'), true, `${c.listId} opens on tap`);

      inp.value = c.query;
      inp.dispatchEvent({ type: 'input' });
      const items = list.querySelectorAll('[data-ac-idx]');
      assert(items.length >= 1, `${c.listId} finds saved person for query`);
      list.dispatchEvent({ type: 'click', target: items[0] });
      assert.strictEqual(extState[c.stateKey], c.expectId, `${c.stateKey} updated from autocomplete`);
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
    vehInput2.dispatchEvent({ type: 'click' }); // tap clears previous value
    assert.strictEqual(vehInput2.value, '');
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

    // Legacy localStorage with 5 recentVehicles must preserve all 5 in vehicles, trim recents to 3 most recent
    const appData = h.api.getAppData();
    assert.strictEqual(appData.vehicles.length, 5, 'All legacy vehicles preserved in saved list');
    assert.deepStrictEqual(
      plain(appData.recentVehicles.map(v => v.plate)),
      ['500005', '400004', '300003'],
      'Recents trimmed to 3 most recent on load'
    );

    // Recording a 6th vehicle keeps max 3 with newest first
    h.api.recordVehicleUsage('600006', 'שישי');
    assert.deepStrictEqual(
      plain(h.api.getAppData().recentVehicles.map(v => v.plate)),
      ['600006', '500005', '400004']
    );

    // Re-using '400004' promotes it to index 0
    h.api.recordVehicleUsage('400004');
    assert.deepStrictEqual(
      plain(h.api.getAppData().recentVehicles.map(v => v.plate)),
      ['400004', '600006', '500005']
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

    // Trimmed to 3 most recent on load
    assert.deepStrictEqual(
      plain(h.api.getAppData().recentPurposes.map(x => x.value)),
      ['נסיעה פרטית', 'לינת בית', 'חניית לילה']
    );

    // Record another purpose -> stays max 3, most recent first
    h.api.recordPurposeUsage('אחזקה');
    assert.deepStrictEqual(
      plain(h.api.getAppData().recentPurposes.map(x => x.value)),
      ['אחזקה', 'נסיעה פרטית', 'לינת בית']
    );

    // Re-pick 'לינת בית' -> moves to index 0
    h.api.recordPurposeUsage('לינת בית');
    assert.deepStrictEqual(
      plain(h.api.getAppData().recentPurposes.map(x => x.value)),
      ['לינת בית', 'אחזקה', 'נסיעה פרטית']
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

    console.log('PASS: Test 5 - Trip purpose recents max 3, most recent first, rendered BELOW input');
  }

  console.log('\nAll 5 Task 5 tests passed.');
}

runTests();
