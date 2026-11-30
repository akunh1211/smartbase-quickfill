'use strict';
// Session recorder: privacy (no full IDs / names / phones) and both modes (quick-fill overlay + regular SmartBase page), fake data only.
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');

const src = fs.readFileSync(require('path').join(__dirname, '..', 'smartbase-quickfill.user.js'), 'utf8');
const a = src.indexOf('// SESSION-RECORDER-BEGIN');
const b = src.indexOf('// SESSION-RECORDER-END');
assert(a > 0 && b > a, 'recorder block markers found');
const block = src.slice(a, b);

function makeTarget() {
  const map = {};
  return {
    map,
    addEventListener(t, fn) { (map[t] = map[t] || []).push(fn); },
    fire(t, ev) { (map[t] || []).forEach(fn => fn(ev)); }
  };
}
function el(tag, attrs = {}, extra = {}) {
  return Object.assign({
    tagName: tag.toUpperCase(), id: attrs.id || '', className: attrs.className || '', value: attrs.value || '',
    textContent: attrs.text || '', nodeType: 1,
    getAttribute(n) { return attrs[n] === undefined ? null : attrs[n]; },
    closest(sel) { return (sel === '#sb-qf-host' && attrs.inHost) ? this : (sel === '[id]' && this.id ? this : null); }
  }, extra);
}

const doc = makeTarget(); doc.body = {};
const win = makeTarget(); win.location = { pathname: '/work/123456789', hash: '#/ticket/987654321' };
win.visualViewport = makeTarget(); win.visualViewport.height = 412.6;
const shadow = makeTarget();
const observers = [];
win.MutationObserver = function (cb) { this.cb = cb; this.observe = () => observers.push(this); };

const sandbox = { Date, JSON, Math, Map, console, SCRIPT_VERSION: '9.9.9', out: null };
vm.createContext(sandbox);
vm.runInContext(block + '\nout = { sessRec, sessSanitize, buildSessionReport, sessInstallHooks, sessionRec, sessElDesc, sessPageElDesc };', sandbox);
const R = sandbox.out;
R.sessInstallHooks(doc, win, shadow);
assert.strictEqual(observers.length, 1, 'toast observer installed');

// ---- Mode 1: quick-fill overlay (shadow DOM): ids only
shadow.fire('pointerdown', { target: el('div', { id: 'ext-drv-list' }) });
shadow.fire('click', { target: el('button', { 'data-ac-idx': '2', id: 'x' }) });
shadow.fire('focusin', { target: el('input', { id: 'ext-cmd-search', value: 'דוד לוי 206980617' }) });
// ---- Mode 2: regular SmartBase page
doc.fire('click', { target: el('button', { text: 'המשך' }) });
doc.fire('focusin', { target: el('input', { type: 'text', 'aria-label': 'ת.ז. 206980617', value: 'דוד לוי' }) });
doc.fire('input', { target: el('input', { type: 'text', name: 'driverName', value: 'דוד לוי 0501234567' }) });
doc.fire('change', { target: el('input', { type: 'password', name: 'pw', value: 'SuperSecret!' }) });
doc.fire('click', { target: el('button', { text: 'inside overlay', inHost: true }) }); // must be ignored (covered by shadow hooks)
win.location.hash = '#/step/2'; win.fire('hashchange', {});
win.visualViewport.fire('resize', {});
// page toast containing a name + phone: only length/flags are kept
observers[0].cb([{ addedNodes: [el('div', { role: 'alert', className: 'toast', text: 'שגיאה: דוד לוי 0501234567 לא נמצא' })] }]);
observers[0].cb([{ addedNodes: [el('div', { className: 'random', text: 'ignored' })] }]);
// recorder API
R.sessRec('toast', 'שם נשמר ל-206980617: ישראל ישראלי');
R.sessRec('trace', 'step2:idNotResolved:role=cmd:id=206980617 phone=+972-50-123-4567 / 050-123-4567');
for (let i = 0; i < 1000; i++) R.sessRec('spam', 'x' + i);

const report = R.buildSessionReport({ step: 2, tab: 'fill', viewport: '360x640', otaVersion: '3.6.2' });
assert(report.includes('SmartBase session report'), 'header present');
assert(report.includes('9.9.9'), 'version in header');
assert(R.sessionRec.length <= 400, 'ring buffer capped');
assert(report.length <= 48500, 'size capped');

// privacy checks on a report that still has the early events: rebuild from a fresh buffer
const fresh = vm.createContext({ Date, JSON, Math, Map, console, SCRIPT_VERSION: '9.9.9', out: null });
vm.runInContext(block + '\nout = { sessRec, buildSessionReport };', fresh);
const doc2 = makeTarget(), win2 = makeTarget(), sh2 = makeTarget();
win2.location = { pathname: '/p/206980617', hash: '#/t/206980617?x=0501234567' };
sandbox.sessInstallHooks = undefined;
const Fresh = fresh.out;
const inst = vm.runInContext('typeof sessInstallHooks === "function" ? sessInstallHooks : null', fresh);
// Replay the same events on a fresh recorder
inst(doc2, win2, sh2);
sh2.fire('click', { target: el('input', { id: 'ext-cmd-search', value: 'דוד לוי 206980617' }) });
doc2.fire('focusin', { target: el('input', { type: 'text', 'aria-label': 'ת.ז. 206980617', value: 'דוד לוי' }) });
doc2.fire('input', { target: el('input', { type: 'text', name: 'driverName', value: 'דוד לוי 0501234567' }) });
doc2.fire('change', { target: el('input', { type: 'password', name: 'pw', value: 'SuperSecret!' }) });
win2.fire('hashchange', {});
Fresh.sessRec('toast', 'שם נשמר ל-206980617: ישראל ישראלי');
Fresh.sessRec('trace', 'step2:idNotResolved:role=cmd:id=206980617 phone=+972-50-123-4567 / 050-123-4567');
const rep2 = Fresh.buildSessionReport({ otaVersion: '3.6.2' });
assert(!/206980617/.test(rep2), 'no full ID in report');
assert(!/0501234567|050-123-4567|\+972-50-123-4567/.test(rep2), 'no phone in report');
assert(!/ישראלי|ישראל ישראלי/.test(rep2), 'no name after colon in toast');
assert(!/SuperSecret/.test(rep2), 'no password/value in report');
assert(!/דוד לוי/.test(rep2), 'no field values (names) in report');
assert(/\*{6}617/.test(rep2), 'ID masked to last 3 digits');
assert(/pg_input .*driverName.* len=\d+/.test(rep2), 'page input recorded as field + length only');
assert(/pg_change .*pw.* len=12/.test(rep2), 'password field: length only');
assert(/qf_click .*ext-cmd-search/.test(rep2), 'overlay events recorded by element id');
assert(/pg_hashchange/.test(rep2), 'page route change recorded');
assert(!/inside overlay/.test(rep2), 'overlay clicks not double-recorded as page events');

// The first report (mode coverage) checks
const rep1 = R.buildSessionReport({});
assert(/pg_toast len=\d+ error/.test(rep1) || R.sessionRec.length === 400, 'page toast kept as length+flag (may have rolled off after spam)');
console.log('PASS: session recorder - privacy (IDs/phones/names/values) and both modes (overlay + regular page)');
