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
