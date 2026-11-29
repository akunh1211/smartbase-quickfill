# SmartBase QuickFill - Task List for Antigravity

Execute the tasks below IN ORDER (1, 2, 3, 4). For every task: make small safe steps, show each change before applying it, run the acceptance checks at the end of the task, and report the results for that task before moving to the next one. Do not change UI text unless a task says so. Never print or log full ID numbers; mask all but the last 3 digits.

---

## Task 1 - Fix quick close: press "כן, הגעתי" automatically, then fill end km

Quick close (סגירה מהירה) is broken at its first step: after the user confirms in the quick-close modal, `executeQuickCloseOnPage()` never actually presses "כן, הגעתי". Fix this first, then the km field. Work in small steps and show me each change.

1. Diagnose before changing: on a real active ticket, run the existing finder (`findYesArrivedButton`) from the console on BOTH screens (tickets list and inside the ticket) and report: which elements on each screen contain the text "כן, הגעתי", their tag/role, their full textContent, and which one the current matchers accept or reject and why. Show me this output.
2. Fix the matcher: find the arrival-confirmation element by containing text (not exact full-text match), accept any clickable element OR its closest clickable ancestor (button, [role=button], a, or an element with a React onClick in its fiber), and ignore anything inside `#sb-qf-host`. If several tickets on the list each show "כן, הגעתי", choose the one inside the ACTIVE ticket's card (the ticket this trip was started from, matched by ticket id/route already stored in the trip state), never a different ticket.
3. Fix the timing: raise the search timeout from 4.5s to 10s, and if the element is not found, retry once after navigating to the other view (list <-> ticket) before giving up.
4. Click robustly: use the existing `safeReactClick` path (React fiber onClick, then full pointer/mouse event sequence), then VERIFY the click worked: within 6s the "הנסיעה הסתיימה?" dialog must appear. If it does not, show a Hebrew toast saying the arrival button was found but the dialog did not open, and stop.
5. Then the km field: in that dialog, fill ONLY the ק"מ סיום input (locate it by its label, never "the first visible input", since the dialog also has an end-time input), value = start odometer + tracked km rounded up, via the native setter + input event. Press exactly "סיום נסיעה" (remove the loose "כן" fallback from the confirm matcher).
6. Verify closure: after pressing, wait up to 8s for the dialog to close and the ticket to show closed; only then show the success toast. If סיום נסיעה stays disabled, surface SmartBase's validation message in a Hebrew toast and do not claim success.

Acceptance checks:
- (a) On a real active ticket, one tap on סגירה מהירה presses "כן, הגעתי" by itself, fills the km, and the ticket ends closed in the list.
- (b) When the button is on the other view (list vs ticket), the flow still finds it.
- (c) With two active tickets, only the correct ticket is closed.
- (d) Every failure path says in Hebrew exactly what was not found.
- (e) Double-tap never submits twice.

---

## Task 2 - Fix km precision of the live trip tracking

In `android-app/app/src/il/smartbase/quickfill/TripForegroundService.java`, fix the trip distance accuracy. The tracked distance drifts several km from reality on long trips and the error grows with trip duration. Make these targeted changes only, keep all notifications and UI text unchanged.

1. Stop distance zig-zag: remove the `NETWORK_PROVIDER` registration in `registerLocationListeners()` and use `GPS_PROVIDER` only (or migrate to FusedLocationProviderClient with PRIORITY_HIGH_ACCURACY if you prefer; either way, a single high-accuracy source).
2. In `onLocationChanged()`, tighten filtering: reject fixes with accuracy worse than 20m; before adding a segment, subtract the current fix's accuracy radius from the distance and floor at 0 (`dist = max(0, dist - loc.getAccuracy())`); keep the 12m stationary floor but make it `max(12, accuracy)`.
3. Add a plausibility guard: while `loc.getSpeed()` reports under 0.5 m/s for 3 consecutive fixes, add nothing (standstill must add exactly zero).
4. Apply the identical formula in the browser fallback watcher in `smartbase-quickfill.user.js` (the `watchPosition` callback near `haversineMeters`) so both paths agree.
5. Add a debug counter (accessible via the existing trip state, no UI change): fixesReceived, fixesRejectedAccuracy, fixesRejectedStationary, metersAdded.

Acceptance checks:
- (a) Phone left stationary indoors for 15 minutes adds 0.0 km.
- (b) A recorded GPX replay or simulated fixes of a known 10.0 km route totals between 9.8 and 10.2 km.
- (c) The debug counters increment as expected.
- (d) The trip bar and notifications still update while driving with the screen off.

---

## Task 3 - Fix ID recognition and auto-learn of people (ID + role + name)

In `smartbase-quickfill.user.js`, quick-fill of step 2 must reliably type the 9-digit ID for driver (נהג), mission commander (מפקד משימה) and dispatcher (מפקד משלח), and after SmartBase resolves each person, automatically save ID + role + full name into the permanent people list in the ניהול tab. The fill currently fails because `fillOfficialIdByFactorType()` uses hardcoded selectors (`input[name="id"][id="1|2|3"]`) and a 1.8s timeout. Fix in small steps:

1. On the real SmartBase step 2 page, inspect the live DOM of the three ID fields and print their actual attributes (name, id, aria-label, placeholder, enclosing card heading). Show me the findings before changing code.
2. Rewrite `fillOfficialIdByFactorType()` to locate each field by its role card (the card headed בחירת נהג / בחירת מפקד משימה / בחירת מפקד משלח) and the text input inside it, waiting up to 6s after clicking the matching "בחירת ..." button. Keep the React fiber `onInputChange` path, with `setNativeInputValue` + input/blur events as fallback.
3. After typing each ID, wait up to 6s for SmartBase to resolve the person's name; then call the existing `learnNamesFromSmartBaseState()` and verify the person landed in `appData.people` with a real name (not the "ממתין לשם" placeholder). If resolution fails, show a Hebrew toast "ת"ז לא זוהתה ב-SmartBase" and continue with the other roles.
4. If `missionCtx.officials` no longer carries the resolved names, extend `learnNamesFromSmartBaseState()` to read the names from the step 2 DOM / crew section instead. Never overwrite a saved real name with an empty or placeholder value.

Acceptance checks:
- (a) A NEW 9-digit ID typed in quick-fill ends up in the ניהול people list with the correct name and role after the ticket opens.
- (b) Next time, typing part of the name OR the ID in the role search box selects that person.
- (c) An ID SmartBase does not know produces the toast and no crash.
- (d) Full ID numbers never appear in console or logs (mask all but the last 3 digits).

---

## Task 4 - Signing security and controlled release channel

Secure the APK build and give the app a controlled update channel. Requirements: friends install the APK once and auto-update in the background, but updates reach phones ONLY when the owner explicitly publishes; ordinary commits to main must never change installed apps. Work in small steps.

1. Keystore: in `build-apk.ps1`, remove the hardcoded password "SmartBase2026!" entirely. Read it from the environment variable `SB_KEYSTORE_PASS` and stop with a clear message if it is missing. Generate a NEW keystore (new file, new strong password stored only on the owner's machine, never in the repo or scripts). Print the new certificate fingerprint at the end of the build. Note in a Hebrew comment: existing installs cannot update over the old signature; everyone uninstalls and reinstalls once with this APK.
2. Release channel layout: create a dedicated `release` branch whose only job is OTA. It contains `ota/latest.json` and `ota/quickfill.js`. `latest.json` holds: `{"version": "x.y.z", "url": "https://raw.githubusercontent.com/akunh1211/smartbase-quickfill/release/ota/quickfill.js", "sha256": "<hex>", "minAppVersionCode": 19}`. Main-branch work never touches this branch.
3. App side (`MainActivity.java`): change the OTA sync to (a) download `ota/latest.json` from the raw release-branch URL, (b) compare its version with the currently loaded script version, (c) download the script from the url field, (d) compute the script's SHA-256 and REFUSE to save or execute it if it does not equal the sha256 in latest.json or if the JSON is malformed, keeping the current script in that case, (e) keep the existing version-compare and stale-cache purge logic.
4. One-command publish: add `publish-ota.ps1` that (a) reads the version from the `@version` line of `smartbase-quickfill.user.js`, (b) copies the script to `ota/quickfill.js`, (c) computes its SHA-256 and writes `ota/latest.json`, (d) commits these two files to the `release` branch and pushes, (e) prints "פורסם! גרסה X תגיע לטלפונים בהפעלה הבאה של האפליקציה". Publishing is the ONLY way phones update.

Acceptance checks:
- (a) A normal commit to main changes nothing on installed phones.
- (b) After running `publish-ota.ps1`, a phone picks up the new script on the next app launch.
- (c) If one byte of the published script is altered (simulated tamper), the app rejects it and keeps the old script.
- (d) Building the APK without `SB_KEYSTORE_PASS` set fails with the clear message.
- (e) The repo contains no password or keystore file anywhere.
