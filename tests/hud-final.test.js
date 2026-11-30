'use strict';
const fs = require('fs'), assert = require('assert');
const src = fs.readFileSync(require('path').join(__dirname, '..', 'smartbase-quickfill.user.js'), 'utf8');
const hud = src.slice(src.indexOf('.ticket-hud {'), src.indexOf('.ticket-hud.show'));
assert(/pointer-events:\s*none/.test(hud), 'HUD never intercepts taps meant for page buttons');
assert(/top:\s*150px/.test(hud) && /bottom:\s*auto/.test(hud), 'HUD sits at the top, not over the bottom confirm button');
assert(/\.ticket-hud button[^{]*\{\s*pointer-events:\s*auto/.test(src), 'HUD buttons stay tappable');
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
  assert(src.includes('autoStartSignWatchFromList') && src.includes('autoStartSignWatchFromList();\n    const meta') && j.includes('if (withMe > 0) renew('), 'auto start from list + open ticket keeps native alive');
  console.log('PASS: signature alert wiring');
}
