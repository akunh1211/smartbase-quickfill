package il.smartbase.quickfill;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.webkit.CookieManager;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.Set;
import java.util.TreeSet;

/**
 * Background alert: polls SmartBase's own missions-by-user list (same request the page makes, with the app's own
 * logged-in session) and notifies when a ticket waits for MY signature. Separate from TripForegroundService on purpose.
 * Nothing is sent anywhere except to smartbase.digital.idf.il. The session token is kept in memory only.
 */
public class SigAlertService extends Service {
    public static final String ACTION_ON = "il.smartbase.quickfill.ACTION_SIGALERT_ON";
    public static final String ACTION_OFF = "il.smartbase.quickfill.ACTION_SIGALERT_OFF";
    public static final String CHANNEL_FG = "sb_sigalert_fg";
    public static final int NOTIF_ID_FG = 4010;
    public static final int NOTIF_ID_PENDING = 4011;
    public static final int NOTIF_ID_EXPIRED = 4012;
    private static final String PREFS = "sb_sigalert";
    private static final long POLL_MS = 10000L;
    private static final long MAX_BACKOFF_MS = 60000L;
    private volatile long intervalMs = POLL_MS;

    private void backoff() {
        intervalMs = Math.min(MAX_BACKOFF_MS, intervalMs * 2);
    }

    private void recover() {
        intervalMs = POLL_MS;
    }
    private static final String HOST = "https://smartbase.digital.idf.il/";

    private static volatile String authHeader = "";
    private static volatile String userAgent = "";
    private static volatile String diag = "off";
    private static volatile boolean running = false;

    private Handler handler;
    private PowerManager.WakeLock wakeLock;
    private volatile boolean pollInFlight = false;
    private volatile int closedReads = 0;
    private volatile String closedTid = "";
    private final Set<String> notifiedIds = new HashSet<>();
    private final Set<String> pendingLastPoll = new HashSet<>();
    private boolean expiredShown = false;

    private final Runnable pollRunnable = new Runnable() {
        @Override
        public void run() {
            if (!running) return;
            if (!isActiveNow(SigAlertService.this)) {
                stopAlert();
                return;
            }
            if (!pollInFlight) pollAsync();
            if (handler != null) handler.postDelayed(this, intervalMs);
        }
    };

    public static String getDiag() {
        return diag;
    }

    private static final long WINDOW_MS = 15L * 60L * 1000L;

    /** True while the 10-minute window after the last app use is open, or while a trip is running. */
    public static boolean isActiveNow(Context ctx) {
        try {
            if (TripForegroundService.isTripActive()) return true;
            long until = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getLong("activeUntil", 0L);
            return System.currentTimeMillis() < until;
        } catch (Exception e) {
            return false;
        }
    }

    public static boolean hasConfig(Context ctx) {
        try {
            SharedPreferences sp = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            return sp.getString("apiUrl", "").startsWith(HOST) && sp.getString("myId", "").length() >= 7;
        } catch (Exception e) {
            return false;
        }
    }

    /** Renews the 10-minute window (every app open / use). */
    public static void renew(Context ctx) {
        try {
            ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putLong("activeUntil", System.currentTimeMillis() + WINDOW_MS).apply();
        } catch (Exception ignored) {
        }
    }

    public static void saveConfig(Context ctx, String apiUrl, String body, String myId, String ignoreId, String auth, String ua) {
        try {
            SharedPreferences.Editor ed = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit();
            if (apiUrl != null && !apiUrl.isEmpty()) ed.putString("apiUrl", apiUrl);
            ed.putString("body", body == null || body.isEmpty() ? "{}" : body);
            if (myId != null && !myId.isEmpty()) ed.putString("myId", myId);
            ed.putString("ignoreId", ignoreId == null ? "" : ignoreId);
            ed.putLong("activeUntil", System.currentTimeMillis() + WINDOW_MS);
            ed.apply();
        } catch (Exception ignored) {
        }
        if (auth != null && !auth.isEmpty()) authHeader = auth;
        if (ua != null && !ua.isEmpty()) userAgent = ua;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        handler = new Handler(Looper.getMainLooper());
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : null;
        ensureChannels(this);
        if (ACTION_OFF.equals(action)) {
            try {
                // "כבה" in the notification: pause until the app is opened again
                getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putLong("activeUntil", 0L).apply();
            } catch (Exception ignored) {
            }
            stopAlert();
            return START_NOT_STICKY;
        }
        // ACTION_ON or a sticky restart: always satisfy startForeground first.
        showForeground();
        if (!isActiveNow(this) || !hasConfig(this)) {
            stopAlert();
            return START_NOT_STICKY;
        }
        diag = "on";
        recover();
        if (!running) {
            running = true;
            if (handler != null) {
                handler.removeCallbacks(pollRunnable);
                handler.postDelayed(pollRunnable, 2000L);
            }
        }
        return START_STICKY;
    }

    private void stopAlert() {
        running = false;
        diag = "off";
        if (handler != null) handler.removeCallbacks(pollRunnable);
        cancel(NOTIF_ID_PENDING);
        cancel(NOTIF_ID_EXPIRED);
        cancel(NOTIF_ID_FG);
        try {
            stopForeground(true);
        } catch (Exception ignored) {
        }
        stopSelf();
    }

    @Override
    public void onDestroy() {
        running = false;
        if (handler != null) handler.removeCallbacks(pollRunnable);
        super.onDestroy();
    }

    static void ensureChannels(Context ctx) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        NotificationChannel fg = new NotificationChannel(CHANNEL_FG, "מעקב חתימות ממתינות", NotificationManager.IMPORTANCE_LOW);
        fg.setDescription("התראה קבועה בזמן שהמעקב פעיל");
        fg.enableVibration(false);
        fg.setSound(null, null);
        nm.createNotificationChannel(fg);
        TripForegroundService.ensureNotificationChannels(ctx);
    }

    private PendingIntent offPi() {
        Intent i = new Intent(this, SigAlertService.class);
        i.setAction(ACTION_OFF);
        int f = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);
        return PendingIntent.getService(this, 4510, i, f);
    }

    /** One-off high-priority text notification (e.g. "vehicle already in an open ticket"). */
    public static void postNote(Context ctx, int id, String title, String text) {
        try {
            TripForegroundService.ensureNotificationChannels(ctx);
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            Intent open = new Intent(ctx, MainActivity.class);
            open.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_NEW_TASK);
            int f = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);
            Notification.Builder b = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                    ? new Notification.Builder(ctx, TripForegroundService.CHANNEL_ALERTS) : new Notification.Builder(ctx);
            b.setSmallIcon(android.R.drawable.ic_dialog_alert)
                    .setContentTitle(title == null ? "" : title)
                    .setContentText(text == null ? "" : text)
                    .setStyle(new Notification.BigTextStyle().bigText(text == null ? "" : text))
                    .setContentIntent(PendingIntent.getActivity(ctx, 4513, open, f))
                    .setAutoCancel(true);
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) b.setPriority(Notification.PRIORITY_HIGH);
            nm.notify(id, b.build());
        } catch (Exception ignored) {
        }
    }

    private PendingIntent openPi(String url, int req) {
        Intent open = new Intent(this, MainActivity.class);
        open.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_NEW_TASK);
        if (url != null && !url.isEmpty()) open.putExtra("ticketUrl", url);
        int f = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);
        return PendingIntent.getActivity(this, req, open, f);
    }

    private Notification.Builder builder(String channel) {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.O ? new Notification.Builder(this, channel) : new Notification.Builder(this);
    }

    private void showForeground() {
        Notification.Builder b = builder(CHANNEL_FG)
                .setSmallIcon(android.R.drawable.ic_popup_reminder)
                .setContentTitle("🔔 מעקב חתימות ממתינות פעיל")
                .setContentText("בודק כל כ-10 שניות • נעצר 15 דקות אחרי סגירת האפליקציה (או בסוף הנסיעה)")
                .setOngoing(true)
                .setContentIntent(openPi("", 4511))
                .addAction(android.R.drawable.ic_menu_close_clear_cancel, "כבה", offPi());
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) b.setPriority(Notification.PRIORITY_LOW);
        Notification n = b.build();
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIF_ID_FG, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            } else {
                startForeground(NOTIF_ID_FG, n);
            }
        } catch (Exception e) {
            post(NOTIF_ID_FG, n);
        }
    }

    private void post(int id, Notification n) {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            try {
                nm.notify(id, n);
            } catch (SecurityException ignored) {
            }
        }
    }

    private void cancel(int id) {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) nm.cancel(id);
    }

    private static String idDigits(JSONObject off) {
        String raw = "";
        String[] keys = {"id", "tz", "idNumber", "nationalId"};
        for (String k : keys) {
            if (off.has(k) && !off.isNull(k)) {
                raw = off.optString(k, "");
                if (!raw.isEmpty()) break;
            }
        }
        String d = raw.replaceAll("[^0-9]", "");
        if (d.length() == 7 || d.length() == 8) {
            StringBuilder sb = new StringBuilder();
            for (int i = d.length(); i < 9; i++) sb.append('0');
            d = sb.append(d).toString();
        }
        return d;
    }

    private void pollAsync() {
        SharedPreferences sp = getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        final String apiUrl = sp.getString("apiUrl", "");
        final String body = sp.getString("body", "{}");
        String myIdRaw = sp.getString("myId", "").replaceAll("[^0-9]", "");
        while (myIdRaw.length() >= 7 && myIdRaw.length() < 9) myIdRaw = "0" + myIdRaw;
        final String myId = myIdRaw;
        final String ignoreId = sp.getString("ignoreId", "").replaceAll("[^0-9]", "");
        if (apiUrl == null || !apiUrl.startsWith(HOST)) {
            diag = "waiting: page has not shared the list request yet (open the tickets list once)";
            return;
        }
        if (myId.length() < 7) {
            diag = "waiting: own ID unknown";
            return;
        }
        pollInFlight = true;
        acquireWake();
        Thread t = new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                String cookies = "";
                try {
                    cookies = CookieManager.getInstance().getCookie("https://smartbase.digital.idf.il");
                } catch (Exception ignored) {
                }
                conn = (HttpURLConnection) new URL(apiUrl).openConnection();
                conn.setRequestMethod("POST");
                conn.setConnectTimeout(8000);
                conn.setReadTimeout(8000);
                conn.setDoOutput(true);
                conn.setUseCaches(false);
                conn.setRequestProperty("Content-Type", "application/json");
                conn.setRequestProperty("Accept", "application/json, text/plain, */*");
                conn.setRequestProperty("Origin", "https://smartbase.digital.idf.il");
                conn.setRequestProperty("Referer", "https://smartbase.digital.idf.il/");
                if (cookies != null && !cookies.isEmpty()) conn.setRequestProperty("Cookie", cookies);
                if (authHeader != null && !authHeader.isEmpty()) conn.setRequestProperty("Authorization", authHeader);
                if (userAgent != null && !userAgent.isEmpty()) conn.setRequestProperty("User-Agent", userAgent);
                byte[] bytes = (body == null || body.isEmpty() ? "{}" : body).getBytes(StandardCharsets.UTF_8);
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(bytes);
                }
                int code = conn.getResponseCode();
                if (code == 401 || code == 403) {
                    final int c = code;
                    if (!running) return;
                    diag = "http " + c + " (session expired?)";
                    backoff();
                    if (handler != null) handler.post(this::onSessionExpired);
                    return;
                }
                if (code != 200 && code != 201) {
                    diag = "http " + code;
                    backoff();
                    return;
                }
                StringBuilder sb = new StringBuilder();
                try (InputStream is = conn.getInputStream();
                     BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))) {
                    String line;
                    while ((line = br.readLine()) != null) sb.append(line);
                }
                JSONArray arr = new JSONArray(sb.toString());
                int active = 0, withMe = 0, pendingMine = 0;
                TreeSet<String> offKeys = new TreeSet<>();
                final Set<String> pendingNow = new HashSet<>();
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject m = arr.optJSONObject(i);
                    if (m == null) continue;
                    int st = m.has("missionStatusId") ? m.optInt("missionStatusId", 0) : m.optInt("mission_status_id", 0);
                    String endT = m.isNull("endTime") ? "" : m.optString("endTime", "").trim();
                    if (st == 4 || !endT.isEmpty()) continue;
                    active++;
                    JSONArray officials = m.optJSONArray("officials");
                    if (officials == null) continue;
                    for (int o = 0; o < officials.length(); o++) {
                        JSONObject off = officials.optJSONObject(o);
                        if (off == null) continue;
                        java.util.Iterator<String> it = off.keys();
                        while (it.hasNext() && offKeys.size() < 20) offKeys.add(it.next());
                        if (!myId.equals(idDigits(off))) continue;
                        withMe++;
                        if (!off.optBoolean("isSigned", false)) {
                            String mid = String.valueOf(m.optLong("id", 0L));
                            if (!"0".equals(mid) && !mid.equals(ignoreId)) {
                                pendingMine++;
                                pendingNow.add(mid);
                            }
                        }
                    }
                }
                // Trip in progress and the server says its ticket is closed / has an end time: stop tracking (2 reads in a row).
                try {
                    String tid = TripForegroundService.isTripActive() ? TripForegroundService.getActiveTicketId().replaceAll("[^0-9]", "") : "";
                    boolean closedNow = false;
                    if (!tid.isEmpty()) {
                        for (int i = 0; i < arr.length(); i++) {
                            JSONObject m = arr.optJSONObject(i);
                            if (m == null || !tid.equals(String.valueOf(m.optLong("id", 0L)))) continue;
                            int st2 = m.has("missionStatusId") ? m.optInt("missionStatusId", 0) : m.optInt("mission_status_id", 0);
                            String e2 = m.isNull("endTime") ? "" : m.optString("endTime", "").trim();
                            closedNow = (st2 == 4 || !e2.isEmpty());
                            break;
                        }
                    }
                    if (!tid.equals(closedTid)) { closedTid = tid; closedReads = 0; }
                    closedReads = closedNow ? closedReads + 1 : 0;
                    final String stopTid = tid;
                    if (closedReads >= 2) {
                        closedReads = 0;
                        if (handler != null) handler.post(() -> {
                            try {
                                if (!TripForegroundService.isTripActive() || !stopTid.equals(TripForegroundService.getActiveTicketId().replaceAll("[^0-9]", ""))) return;
                                Intent stop = new Intent(SigAlertService.this, TripForegroundService.class);
                                stop.setAction(TripForegroundService.ACTION_STOP_TRIP);
                                try {
                                    startService(stop);
                                } catch (Exception e) {
                                    // background-start limits: stopService is always allowed
                                    stopService(new Intent(SigAlertService.this, TripForegroundService.class));
                                }
                                postNote(SigAlertService.this, 4014, "✅ הנסיעה נסגרה", "הכרטיס נסגר ב-SmartBase, מעקב הק\"מ והזמן הופסק");
                            } catch (Exception ignored) {
                            }
                        });
                    }
                } catch (Exception ignored) {
                }
                if (!running) return;
                recover();
                // An open ticket that includes me = a trip in progress: keep watching until it is closed.
                if (withMe > 0) renew(SigAlertService.this);
                diag = "ok missions=" + arr.length() + " active=" + active + " withMe=" + withMe + " pendingMine=" + pendingMine
                        + " officialKeys=" + offKeys;
                if (handler != null) handler.post(() -> onPendingResult(pendingNow));
            } catch (Exception e) {
                diag = "error " + e.getClass().getSimpleName();
                backoff();
            } finally {
                if (conn != null) conn.disconnect();
                pollInFlight = false;
                releaseWake();
            }
        });
        t.start();
    }

    private void onPendingResult(Set<String> pendingNow) {
        if (!running) return;
        expiredShown = false;
        cancel(NOTIF_ID_EXPIRED);
        for (String id : pendingNow) {
            // alert only when the ticket was already pending on the previous poll too, once per ticket
            if (pendingLastPoll.contains(id) && !notifiedIds.contains(id)) {
                notifiedIds.add(id);
                notifyPending(id);
            }
        }
        notifiedIds.retainAll(pendingNow);
        pendingLastPoll.clear();
        pendingLastPoll.addAll(pendingNow);
        if (pendingNow.isEmpty()) cancel(NOTIF_ID_PENDING);
    }

    private void notifyPending(String missionId) {
        String url = HOST + "#/task/" + missionId;
        Notification.Builder b = builder(TripForegroundService.CHANNEL_ALERTS)
                .setSmallIcon(android.R.drawable.ic_popup_reminder)
                .setContentTitle("✍️ כרטיס מחכה לחתימה שלך")
                .setContentText("נסיעה " + missionId + " • לחץ כדי לפתוח")
                .setContentIntent(openPi(url, 4512))
                .setAutoCancel(true)
                .addAction(android.R.drawable.ic_menu_close_clear_cancel, "כבה התראות", offPi());
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            b.setPriority(Notification.PRIORITY_HIGH);
            b.setDefaults(Notification.DEFAULT_ALL);
            b.setVibrate(new long[]{0, 400, 200, 400, 200, 600});
        }
        post(NOTIF_ID_PENDING, b.build());
    }

    private void onSessionExpired() {
        if (!running) return;
        if (expiredShown) return;
        expiredShown = true;
        Notification.Builder b = builder(TripForegroundService.CHANNEL_ALERTS)
                .setSmallIcon(android.R.drawable.ic_dialog_alert)
                .setContentTitle("⚠️ ההתחברות ל-SmartBase פגה")
                .setContentText("פתח את האפליקציה כדי שההתראה על חתימות תמשיך לעבוד")
                .setContentIntent(openPi("", 4513))
                .setAutoCancel(true)
                .addAction(android.R.drawable.ic_menu_close_clear_cancel, "כבה התראות", offPi());
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) b.setPriority(Notification.PRIORITY_HIGH);
        post(NOTIF_ID_EXPIRED, b.build());
    }

    private void acquireWake() {
        try {
            if (wakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "smartbase:sigalert");
            }
            if (wakeLock != null) wakeLock.acquire(20000L);
        } catch (Exception ignored) {
        }
    }

    private void releaseWake() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        } catch (Exception ignored) {
        }
    }
}
