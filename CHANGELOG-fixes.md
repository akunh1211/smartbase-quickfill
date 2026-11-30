# יומן שינויים (Changelog)

## משימה 1: סגירה מהירה (Quick Close)
- **מה שונה**: ב-[smartbase-quickfill.user.js](file:///content/repo/smartbase-quickfill.user.js) נוספה `getReactOnClick` (תמיכה ב-`__reactProps$` וב-`__reactFiber$`/`__reactInternalInstance$`) ו-`safeReactClick` עודכנה בהתאם. `findYesArrivedButton` שוכתבה לזיהוי `/כן[,]?\s*הגעתי/`, טיפוס לאב לחיץ קרוב ודירוג כרטיסי נסיעה למניעת בחירת כרטיס שגוי.
- **בדיקות**: בדיקה סטטית מול [smartbase.html](file:///content/repo/smartbase.html); לא בוצעה בדיקה חיה מול `smartbase.digital.idf.il`.
- **סיכונים**: התנהגות DOM חיה באתר הייצור לא אומתה בסביבה זו.

## משימה 2: דיוק מדידת ק"מ (KM Precision)
- **מה שונה**: ב-[TripForegroundService.java](file:///content/repo/android-app/app/src/il/smartbase/quickfill/TripForegroundService.java) וב-[smartbase-quickfill.user.js](file:///content/repo/smartbase-quickfill.user.js) הוגבל המעקב ל-`GPS_PROVIDER` בלבד, נוסף סינון דיוק (`> 20m`), השהיית עמידה (3 דגימות `< 0.5 m/s`), רצפת תנועה `max(12, accuracy)`, מגבלות קפיצה ומוני דיבאג. הוסר חיסור ה-`accuracy` הליניארי מכל מקטע כך שמתווסף המרחק המלא.
- **בדיקות**: `node --check smartbase-quickfill.user.js` עבר; `node tests/km-sim.js` — 6/6 עברו (`0.0 km` בעמידה פנימית, `10.000 km` במסלול 10 ק"מ).
- **סיכונים**: קומפילציית Java באנדרואיד לא הורצה; ללא חיסור `accuracy`, קפיצות GPS בודדות מעל `max(12, accuracy)` כשהמהירות לא זמינה או `>= 0.5 m/s` יוסיפו את מלוא הקפיצה.

## משימה 3: למידת צוות אוטומטית (People Auto-Learn)
- **מה שונה**: ב-[smartbase-quickfill.user.js](file:///content/repo/smartbase-quickfill.user.js) נאכפה סכמת `{ id, name, role }` בלבד תחת שלושת התפקידים (`נהג`, `מפקד משימה`, `מפקד משלח`) ללא טלפון, נוספה הסתרת ת"ז (`maskIdNumber`), איתור כרטיסיות תפקיד ב-DOM של שלב 2 ולמידה ממקורות מרובים (`missionCtx.officials`, `swipperCtx.submissionHistory`, DOM שלב 2 ו-"צוות משימה"), תוך ניהול `pendingNameLookup` ללא שמירת `'ממתין לשם'`.
- **בדיקות**: `node tests/people-autolearn.test.js` — 7/7 עברו.
- **סיכונים**: תלוי במבנה ה-DOM החי של שלב 2 וכרטיס הנסיעה הפתוח.

## משימה 4: חתימת APK ועדכוני OTA
- **מה שונה**: ב-[build-apk.ps1](file:///content/repo/build-apk.ps1) הוסרה סיסמת ה-keystore מהקוד (נדרש `$env:SB_KEYSTORE_PASS`), עודכן נתיב ברירת המחדל ל-`smartbase-release-v2.jks` והודפסה טביעת SHA-256. ב-[MainActivity.java](file:///content/repo/android-app/app/src/il/smartbase/quickfill/MainActivity.java) עבר סנכרון ה-OTA ל-`release/ota/latest.json` עם אימות JSON קשיח, בדיקת `minAppVersionCode` ואימות SHA-256 בזמן קבוע. נוסף [publish-ota.ps1](file:///content/repo/publish-ota.ps1).
- **בדיקות**: לא צוינה הרצת קומפילציית אנדרואיד בסביבה זו.
- **סיכונים**: התקנות קיימות לא יוכלו לשדרג מעל החתימה הישנה ויידרשו להסרה והתקנה מחדש חד-פעמית.

## משימה 5: חוויית שלב 2 ורשימות אחרונות (Step 2 UX & Recents)
- **מה שונה**: ב-[smartbase-quickfill.user.js](file:///content/repo/smartbase-quickfill.user.js) הוגבלו `recentVehicles` ו-`recentPurposes` ל-3 אחרונים (`MAX_RECENTS = 3`) תוך שימור `appData.vehicles`, נוסף פיענוח `מספר + כינוי` (`parseVehicleInput`, `ensureVehicleSaved`), מצב זמני ב-`extState` וחילוץ צוות מדף כרטיס העבודה הראשון.
- **בדיקות**: `node tests/step2-ux-recents.test.js` — 5/5 עברו.
- **סיכונים**: חילוץ הצוות תלוי במבנה ה-DOM של דף כרטיס העבודה הראשון.

NOTE: when merging fixes into main, change @updateURL/@downloadURL back to the main raw URL

## Real-ticket round (TEST app, package il.smartbase.quickfill.fixes, script 3.6.2, app 1.4.1 / code 20)

- Session recorder: privacy-safe log of taps, screens and autopilot steps in both modes (overlay and regular page); IDs, phones, names and typed values are masked. Included in the diagnostics copy.
- Autopilot after the signature is saved: the toast no longer covers the bottom button, the final button is pressed, the first ticket opens (retries until the list appears), then crew names and roles are read and matched BY ROLE to the IDs typed in quick fill (works when two roles share an ID) and saved ID -> name in the Manage tab. Respects the "open ticket after save" option.
- Quick close: runs from the list or ticket "כן, הגעתי" button (entry A) and from the ticket's own "סיום נסיעה" button (entry B). Fills "ק"מ סיום", waits for the dialog button to enable, presses it, verifies closure. The confirm window with editable km stays (correction option). Entry B only clicks the button on the matching ticket.
- Co-sign: for a ticket opened by another crew member the HUD offers "חתימה": presses the sign button (exact 'חתימה', tolerant fallback), replays the saved signature and saves. Never touches km or IDs.
- Signature-waiting alert (SigAlertService, Android only, no on/off switch): polls the missions list every ~10s (backoff x2 up to 60s on errors / 401 / 403 / 429), active for 15 minutes after each app open or use, for the whole trip while km tracking runs, and while an open ticket includes the user. Vibrates and posts a high-priority notification when a ticket waits for the user's signature (tap opens it); "session expired" notice on 401/403; "כבה" action in the notification. The everyone-signed watch now starts automatically when the list shows a ticket waiting for signatures. Existing km tracking and sign watch are unchanged.
- Known limits: not verified on a real pending-signature capture (official fields are assumed from the existing sign-watch parsing); phone battery limits can delay polling; no start after reboot until the app is opened; the auth header is kept in memory only, so after an app restart the first poll relies on cookies until the page re-shares it.

## 1.4.2 / code 21, script 3.6.3 (TEST app)
- Small docked bubble on the left edge (about 35% height, draggable, remembers position). Tap opens a panel: quick fill, quick close, start GPS tracking, co-sign when relevant. Tap again or outside to collapse. Status lines are a thin top strip that does not block page buttons.
- Vehicle, origin, stop and destination rows keep their text on tap (like crew rows). The X clear buttons are removed. The stop stays optional.
- SmartBase refusal on stage 2 (vehicle already in a ticket, driver or mission commander already in another ticket): autopilot stops, Hebrew alert in the panel plus phone notification, back to the tickets list, "retry" button runs only on press. No automatic retry.
- Tracking starts by itself when the list shows everyone signed even if the sign watch is not running (once per ticket, never for closed cards).
- Tracking stops by itself when the server shows the trip's ticket closed or with an end time on two polls in a row. A softer prompt appears when "כן, הגעתי" is gone or the end-km dialog is open (never stops by itself).
- Session recorder keeps SmartBase error wording with digits masked.
