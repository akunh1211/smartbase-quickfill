'use strict';
const fs = require('fs'), assert = require('assert');
const src = fs.readFileSync(require('path').join(__dirname, '..', 'smartbase-quickfill.user.js'), 'utf8');
const dockCss = src.slice(src.indexOf('.qf-dock {'), src.indexOf('.quickfill-fab {'));
assert(/pointer-events:\s*none/.test(dockCss) && /\.qf-dock > \* \{ pointer-events: auto/.test(dockCss), 'dock wrapper never intercepts page taps, only bubble/panel do');
assert(/top:\s*35vh/.test(dockCss) && /left:\s*0/.test(dockCss), 'bubble docked on the left edge at ~35% height');
const toastCss = src.slice(src.indexOf('      .toast {'), src.indexOf('      .toast {') + 700);
assert(/pointer-events:\s*none/.test(toastCss) && /top:\s*0/.test(toastCss), 'toast is a thin top strip that never blocks buttons');
assert(src.includes("sbqf_bubble_v1") && src.includes('clampBubble') && src.includes('visualViewport') && src.includes('setBubbleOpen'), 'bubble: remembers position, clamps to viewport/keyboard');
assert(src.includes("composedPath") && src.includes('qf-panel') && src.includes('id="qp-fill"'), 'outside tap collapses, panel has quick fill');
const fn = src.slice(src.indexOf('async function finishSavedDialogAndOpenFirstTicket'), src.indexOf('async function openSignDialogOnStep3'));
assert(fn.includes("שמרנו את המשימה שלך") && fn.includes('findFirstPendingTicketCard') && fn.includes('attempt <= 6') && fn.includes('__SB_QF_FINAL_OPEN_TS__'), 'final press + open first ticket, once');
assert(src.includes("await finishSavedDialogAndOpenFirstTicket()"), 'autopilot calls it after step 3');
console.log('PASS: HUD placement and final press / open first ticket wiring');
// Co-sign: ticket opened by another crew member -> only sign, never touch km
{
  const body = src.slice(src.indexOf('async function cosignPendingTicket'), src.indexOf('async function openSignDialogOnStep3'));
  assert(body.includes('findCosignButton') && body.includes('finishSignatureAndSave({ forceSave: true })') && body.includes('attempt') === false);
  assert(!/setCurrKilometrage|findField\('odometer'\)|quickOdometer|setNativeInputValue/.test(body), 'cosign never changes km');
  assert(src.includes("id=\"hud-cosign\"") && src.includes("querySelector('#hud-cosign')"), 'HUD offers the sign button');
  const fn = src.slice(src.indexOf('function findCosignButton'), src.indexOf('let cosignInProgress'));
  assert(fn.includes('^חתימה$') && fn.includes('חתימות') && fn.includes("closest('[role=\"dialog\"]"), 'exact first, tolerant fallback, never a dialog button');
  console.log('PASS: co-sign flow wiring (no km change)');
}
// Signature-waiting alert: always on, no toggle, native side owns the 10-minute window
{
  const j = fs.readFileSync(require('path').join(__dirname, '..', 'android-app/app/src/il/smartbase/quickfill/SigAlertService.java'), 'utf8');
  const m = fs.readFileSync(require('path').join(__dirname, '..', 'android-app/app/src/il/smartbase/quickfill/MainActivity.java'), 'utf8');
  assert(src.includes('syncSigAlertNative') && src.includes('setSigAlert') && src.includes('ignoreTicketId') && src.includes('sigAlertDomFallback'));
  assert(!src.includes('qf-bell'), 'no toggle');
  assert(j.includes('POLL_MS = 10000L') && j.includes('MAX_BACKOFF_MS') && j.includes('backoff()') && j.includes('recover()'), '10s poll with backoff');
  assert(j.includes('WINDOW_MS') && j.includes('isTripActive') && j.includes('isSigned') && j.includes('4012'), 'window, trip, pending detection, session expired');
  assert(m.includes('SigAlertService.renew') && m.includes('setSigAlert') && m.includes('getSigAlertDiag'));
  assert(src.includes('autoStartSignWatchFromList') && /autoStartSignWatchFromList\(\);\n[^\n]*has-actions[^\n]*\n    const meta/.test(src) && j.includes('if (withMe > 0) renew('), 'auto start from list + open ticket keeps native alive');
  console.log('PASS: signature alert wiring');
}
// Tap keeps the text on vehicle, origin, stop and destination rows (sticky, like crew rows)
{
  for (const id of ['ext-q-origin', 'ext-q-dest', 'ext-q-stop']) {
    const i = src.indexOf("inputEl: shadow.getElementById('" + id + "')");
    assert(i > 0 && src.slice(i, i + 400).includes('sticky: true'), id + ' is sticky');
  }
  const v = src.indexOf('getItems: buildVehicleItems');
  assert(src.slice(v - 400, v).includes('sticky: true'), 'vehicle row is sticky');
  console.log('PASS: place and vehicle rows keep text on tap');
}
