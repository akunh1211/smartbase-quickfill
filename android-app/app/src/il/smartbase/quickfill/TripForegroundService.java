package il.smartbase.quickfill;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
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
import java.util.Locale;

public class TripForegroundService extends Service implements LocationListener {

    public static final String CHANNEL_ONGOING = "sb_trip_ongoing";
    public static final String CHANNEL_ALERTS = "sb_trip_alerts";

    public static final int NOTIF_ID_ONGOING = 4001;
    public static final int NOTIF_ID_IDLE_ALERT = 4002;
    public static final int NOTIF_ID_ALL_SIGNED = 4003;

    public static final String ACTION_START_TRIP = "il.smartbase.quickfill.ACTION_START_TRIP";
    public static final String ACTION_STOP_TRIP = "il.smartbase.quickfill.ACTION_STOP_TRIP";
    public static final String ACTION_SNOOZE_IDLE = "il.smartbase.quickfill.ACTION_SNOOZE_IDLE";
    public static final String ACTION_ADD_SIM_KM = "il.smartbase.quickfill.ACTION_ADD_SIM_KM";
    public static final String ACTION_TRIGGER_SIM_IDLE = "il.smartbase.quickfill.ACTION_TRIGGER_SIM_IDLE";
    public static final String ACTION_QUICK_CLOSE = "il.smartbase.quickfill.ACTION_QUICK_CLOSE";
    public static final String ACTION_START_SIGN_WATCH = "il.smartbase.quickfill.ACTION_START_SIGN_WATCH";
    public static final String ACTION_STOP_SIGN_WATCH = "il.smartbase.quickfill.ACTION_STOP_SIGN_WATCH";

    private static final long IDLE_THRESHOLD_MS = 30L * 60L * 1000L;
    private static final long SNOOZE_DURATION_MS = 15L * 60L * 1000L;
    private static final long TICK_INTERVAL_MS = 15000L;
    private static final long SIGN_POLL_INTERVAL_MS = 15000L;
    private static final long SIGN_WATCH_MAX_MS = 2L * 60L * 60L * 1000L;
    private static final float MAX_ACCURACY_METERS = 20f;
    private static final float MIN_STATIONARY_METERS = 12f;
    private static final float LOW_SPEED_THRESHOLD_MPS = 0.5f;
    private static final int LOW_SPEED_STANDSTILL_FIXES = 3;
    private static final float MAX_SEGMENT_METERS = 1500f;
    private static final double MAX_SPEED_MPS = 55.0;
    private static final int REANCHOR_REJECTED_FIXES = 3;
    private static final String DEFAULT_MISSIONS_API = "https://smartbase.digital.idf.il/workcard/api/mission/getMissionsByUser";

    private static volatile boolean active = false;

    public static boolean isTripActive() {
        return active;
    }
    public static String getActiveTicketId() {
        final String t = ticketId;
        return t == null ? "" : t;
    }
    private static volatile long tripStartMs = 0L;
    private static volatile long lastMoveMs = 0L;
    private static volatile long snoozeUntilMs = 0L;
    private static volatile boolean idleAlertShown = false;
    private static volatile double totalMeters = 0.0;
    private static volatile int startOdo = 0;
    private static volatile String route = "";
    private static volatile String plate = "";
    private static volatile String ticketUrl = "";
    private static volatile String ticketId = "";
    private static volatile Location lastValidLoc = null;
    private static volatile Location stationaryAnchorLoc = null;
    private static volatile int lowSpeedStreak = 0;
    private static volatile int consecutiveRejectedDist = 0;
    private static volatile int fixesReceived = 0;
    private static volatile int fixesRejectedAccuracy = 0;
    private static volatile int fixesRejectedStationary = 0;
    private static volatile double metersAdded = 0.0;

    // Native background signature watcher (RAM-only, works even when screen is locked)
    private static volatile boolean signWatchActive = false;
    private static volatile long signWatchStartMs = 0L;
    private static volatile String signWatchApiUrl = DEFAULT_MISSIONS_API;
    private static volatile String signWatchAuthHeader = "";
    private static volatile String signWatchRequestBody = "{}";
    private static volatile String signWatchUserAgent = "";
    private static volatile String signWatchTicketId = "";
    private static volatile String signWatchPlate = "";
    private static volatile String signWatchRoute = "";
    private static volatile int signWatchStartOdo = 0;
    private static volatile String signWatchTicketUrl = "";
    private static volatile int signWatchSignedCount = 0;
    private static volatile int signWatchTotalCount = 0;
    private static volatile String signWatchStatusMsg = "";
    private static volatile boolean signWatchPollInFlight = false;

    private LocationManager locationManager;
    private Handler handler;
    private PowerManager.WakeLock signWakeLock;
    private boolean isForegroundStarted = false;

    private final Runnable tickRunnable = new Runnable() {
        @Override
        public void run() {
            if (!active) return;
            updateOngoingNotification();
            long now = System.currentTimeMillis();
            long idleMs = now - lastMoveMs;
            if (idleMs >= IDLE_THRESHOLD_MS && now >= snoozeUntilMs && !idleAlertShown) {
                idleAlertShown = true;
                showIdleReminderNotification();
            }
            if (handler != null) {
                handler.postDelayed(this, TICK_INTERVAL_MS);
            }
        }
    };

    private final Runnable signPollRunnable = new Runnable() {
        @Override
        public void run() {
            if (!signWatchActive) return;
            if (System.currentTimeMillis() - signWatchStartMs > SIGN_WATCH_MAX_MS) {
                stopSignWatchInternal();
                return;
            }
            if (!signWatchPollInFlight) {
                pollSmartBaseSignaturesAsync();
            }
            if (signWatchActive && handler != null) {
                handler.postDelayed(this, SIGN_POLL_INTERVAL_MS);
            }
        }
    };

    public static String getSignWatchStateJson() {
        JSONObject obj = new JSONObject();
        try {
            long now = System.currentTimeMillis();
            long elapsedSec = signWatchActive && signWatchStartMs > 0 ? Math.max(0L, (now - signWatchStartMs) / 1000L) : 0L;
            obj.put("active", signWatchActive);
            obj.put("signedCount", signWatchSignedCount);
            obj.put("totalCount", signWatchTotalCount);
            obj.put("statusMsg", signWatchStatusMsg != null ? signWatchStatusMsg : "");
            obj.put("ticketId", signWatchTicketId != null ? signWatchTicketId : "");
            obj.put("plate", signWatchPlate != null ? signWatchPlate : "");
            obj.put("route", signWatchRoute != null ? signWatchRoute : "");
            obj.put("elapsedSec", elapsedSec);
        } catch (Exception ignored) {
        }
        return obj.toString();
    }

    public static String getTripStateJson() {
        JSONObject obj = new JSONObject();
        try {
            long now = System.currentTimeMillis();
            double km = totalMeters / 1000.0;
            int estOdo = startOdo > 0 ? startOdo + (int) Math.ceil(Math.max(0.0, km)) : 0;
            long elapsedSec = active && tripStartMs > 0 ? Math.max(0L, (now - tripStartMs) / 1000L) : 0L;
            long idleMinutes = active && lastMoveMs > 0 ? Math.max(0L, (now - lastMoveMs) / 60000L) : 0L;

            obj.put("active", active);
            obj.put("startTimeMs", tripStartMs);
            obj.put("elapsedSec", elapsedSec);
            obj.put("gpsKm", Math.round(km * 10.0) / 10.0);
            obj.put("startOdo", startOdo);
            obj.put("estimatedOdo", estOdo);
            obj.put("idleMinutes", idleMinutes);
            obj.put("idleAlertShown", idleAlertShown);
            obj.put("route", route != null ? route : "");
            obj.put("plate", plate != null ? plate : "");
            obj.put("ticketUrl", ticketUrl != null ? ticketUrl : "");
            obj.put("ticketId", ticketId != null ? ticketId : "");
            obj.put("fixesReceived", fixesReceived);
            obj.put("fixesRejectedAccuracy", fixesRejectedAccuracy);
            obj.put("fixesRejectedStationary", fixesRejectedStationary);
            obj.put("metersAdded", Math.round(metersAdded * 10.0) / 10.0);
        } catch (Exception ignored) {
        }
        return obj.toString();
    }

    public static void ensureNotificationChannels(Context ctx) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        NotificationChannel ongoing = new NotificationChannel(
                CHANNEL_ONGOING,
                "מעקב נסיעה פעילה",
                NotificationManager.IMPORTANCE_LOW
        );
        ongoing.setDescription("התראה קבועה המציגה זמן נסיעה, מרחק GPS ומד אוץ משוער");
        ongoing.enableVibration(false);
        ongoing.setSound(null, null);
        nm.createNotificationChannel(ongoing);

        NotificationChannel alerts = new NotificationChannel(
                CHANNEL_ALERTS,
                "התראות כרטיס עבודה",
                NotificationManager.IMPORTANCE_HIGH
        );
        alerts.setDescription("התראות חתימת צוות ותזכורות לסגירת כרטיס עבודה");
        alerts.enableVibration(true);
        nm.createNotificationChannel(alerts);
    }

    public static void showAllSignedNotification(Context ctx, String routeStr, String plateStr, String urlStr) {
        ensureNotificationChannels(ctx);
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        Intent openIntent = new Intent(ctx, MainActivity.class);
        openIntent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_NEW_TASK);
        if (urlStr != null && !urlStr.isEmpty()) {
            openIntent.putExtra("ticketUrl", urlStr);
        }
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);
        PendingIntent contentPi = PendingIntent.getActivity(ctx, 4101, openIntent, piFlags);

        StringBuilder body = new StringBuilder("הכרטיס פעיל — אפשר להתחיל בנסיעה");
        if (routeStr != null && !routeStr.trim().isEmpty()) {
            body.append(" • ").append(routeStr.trim());
        }
        if (plateStr != null && !plateStr.trim().isEmpty()) {
            body.append(" • רכב ").append(plateStr.trim());
        }

        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(ctx, CHANNEL_ALERTS)
                : new Notification.Builder(ctx);

        builder.setSmallIcon(android.R.drawable.ic_menu_directions)
                .setContentTitle("✅ כולם חתמו! אפשר לצאת לנסיעה")
                .setContentText(body.toString())
                .setStyle(new Notification.BigTextStyle().bigText(body.toString()))
                .setContentIntent(contentPi)
                .setAutoCancel(true);

        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            builder.setPriority(Notification.PRIORITY_HIGH);
            builder.setDefaults(Notification.DEFAULT_ALL);
        }

        try {
            nm.notify(NOTIF_ID_ALL_SIGNED, builder.build());
        } catch (SecurityException ignored) {
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        handler = new Handler(Looper.getMainLooper());
        locationManager = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null || intent.getAction() == null) {
            return START_NOT_STICKY;
        }
        String action = intent.getAction();

        if (ACTION_STOP_TRIP.equals(action)) {
            stopTripInternal();
            return START_NOT_STICKY;
        }

        if (ACTION_SNOOZE_IDLE.equals(action)) {
            long now = System.currentTimeMillis();
            snoozeUntilMs = now + SNOOZE_DURATION_MS;
            lastMoveMs = now;
            idleAlertShown = false;
            cancelNotification(NOTIF_ID_IDLE_ALERT);
            updateOngoingNotification();
            return START_STICKY;
        }

        if (ACTION_ADD_SIM_KM.equals(action)) {
            if (active) {
                double extraKm = intent.getDoubleExtra("km", 0.0);
                if (extraKm > 0) {
                    totalMeters += extraKm * 1000.0;
                    lastMoveMs = System.currentTimeMillis();
                    idleAlertShown = false;
                    cancelNotification(NOTIF_ID_IDLE_ALERT);
                    updateOngoingNotification();
                }
            }
            return START_STICKY;
        }

        if (ACTION_TRIGGER_SIM_IDLE.equals(action)) {
            if (active) {
                idleAlertShown = true;
                showIdleReminderNotification();
            }
            return START_STICKY;
        }

        if (ACTION_START_SIGN_WATCH.equals(action)) {
            String newApiUrl = intent.getStringExtra("apiUrl");
            String newAuth = intent.getStringExtra("authHeader");
            String newReqBody = intent.getStringExtra("requestBody");
            String newUa = intent.getStringExtra("userAgent");
            String newTicketId = intent.getStringExtra("ticketId");
            String newPlate = intent.getStringExtra("plate");
            String newRoute = intent.getStringExtra("route");
            int newStartOdo = intent.getIntExtra("startOdo", 0);
            String newTicketUrl = intent.getStringExtra("ticketUrl");

            signWatchApiUrl = (newApiUrl != null && newApiUrl.startsWith("https://smartbase.digital.idf.il/"))
                    ? newApiUrl : DEFAULT_MISSIONS_API;
            signWatchAuthHeader = newAuth != null ? newAuth : "";
            signWatchRequestBody = (newReqBody != null && !newReqBody.isEmpty()) ? newReqBody : "{}";
            signWatchUserAgent = newUa != null ? newUa : "";
            signWatchTicketId = newTicketId != null ? newTicketId.trim() : "";
            signWatchPlate = newPlate != null ? newPlate.trim() : "";
            signWatchRoute = newRoute != null ? newRoute.trim() : "";
            signWatchStartOdo = Math.max(0, newStartOdo);
            signWatchTicketUrl = newTicketUrl != null ? newTicketUrl.trim() : "";
            signWatchSignedCount = 0;
            signWatchTotalCount = 0;
            signWatchStatusMsg = "";
            signWatchStartMs = System.currentTimeMillis();
            signWatchActive = true;

            ensureNotificationChannels(this);
            Notification watchNotif = buildSignWatchNotification();
            if (!active) {
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        startForeground(NOTIF_ID_ONGOING, watchNotif, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
                    } else {
                        startForeground(NOTIF_ID_ONGOING, watchNotif);
                    }
                    isForegroundStarted = true;
                } catch (Exception se) {
                    isForegroundStarted = false;
                    postNotificationSafe(NOTIF_ID_ONGOING, watchNotif);
                }
            } else {
                // startForegroundService() requires startForeground() again, even when a trip is already running.
                try {
                    Notification ongoing = buildOngoingNotification();
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        startForeground(NOTIF_ID_ONGOING, ongoing, hasLocationPermission()
                                ? ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION
                                : ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
                    } else {
                        startForeground(NOTIF_ID_ONGOING, ongoing);
                    }
                    isForegroundStarted = true;
                } catch (Exception e) {
                    try {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                            startForeground(NOTIF_ID_ONGOING, buildOngoingNotification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
                            isForegroundStarted = true;
                        }
                    } catch (Exception ignored) {
                    }
                }
            }
            acquireSignWakeLock();
            if (handler != null) {
                handler.removeCallbacks(signPollRunnable);
                handler.postDelayed(signPollRunnable, 1000L);
            }
            return START_STICKY;
        }

        if (ACTION_STOP_SIGN_WATCH.equals(action)) {
            stopSignWatchInternal();
            return START_NOT_STICKY;
        }

        if (ACTION_START_TRIP.equals(action)) {
            startTripInternal(
                    intent.getStringExtra("route"),
                    intent.getStringExtra("plate"),
                    intent.getIntExtra("startOdo", 0),
                    intent.getStringExtra("ticketUrl"),
                    intent.getStringExtra("ticketId")
            );
            return START_STICKY;
        }

        return START_NOT_STICKY;
    }

    private void startTripInternal(String newRoute, String newPlate, int newStartOdo, String newUrl, String newTicketId) {
        if (signWatchActive) {
            signWatchActive = false;
            if (handler != null) {
                handler.removeCallbacks(signPollRunnable);
            }
            releaseSignWakeLock();
        }

        long now = System.currentTimeMillis();
        route = newRoute != null ? newRoute : "";
        plate = newPlate != null ? newPlate : "";
        startOdo = Math.max(0, newStartOdo);
        ticketUrl = newUrl != null ? newUrl : "";
        ticketId = newTicketId != null ? newTicketId : "";

        totalMeters = 0.0;
        tripStartMs = now;
        lastMoveMs = now;
        snoozeUntilMs = 0L;
        idleAlertShown = false;
        lastValidLoc = null;
        stationaryAnchorLoc = null;
        lowSpeedStreak = 0;
        consecutiveRejectedDist = 0;
        fixesReceived = 0;
        fixesRejectedAccuracy = 0;
        fixesRejectedStationary = 0;
        metersAdded = 0.0;
        active = true;

        ensureNotificationChannels(this);
        cancelNotification(NOTIF_ID_IDLE_ALERT);

        Notification notif = buildOngoingNotification();
        boolean hasLocPerm = hasLocationPermission();
        if (hasLocPerm) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    startForeground(NOTIF_ID_ONGOING, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
                } else {
                    startForeground(NOTIF_ID_ONGOING, notif);
                }
                isForegroundStarted = true;
            } catch (Exception se) {
                isForegroundStarted = false;
                postNotificationSafe(NOTIF_ID_ONGOING, notif);
            }
            registerLocationListeners();
        } else {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    startForeground(NOTIF_ID_ONGOING, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
                } else {
                    startForeground(NOTIF_ID_ONGOING, notif);
                }
                isForegroundStarted = true;
            } catch (Exception se) {
                isForegroundStarted = false;
                postNotificationSafe(NOTIF_ID_ONGOING, notif);
            }
        }

        if (handler != null) {
            handler.removeCallbacks(tickRunnable);
            handler.postDelayed(tickRunnable, TICK_INTERVAL_MS);
        }
    }

    private void acquireSignWakeLock() {
        try {
            if (signWakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    signWakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "SmartBaseQuickFill::SignWatchLock");
                    signWakeLock.setReferenceCounted(false);
                }
            }
            if (signWakeLock != null && !signWakeLock.isHeld()) {
                signWakeLock.acquire(SIGN_WATCH_MAX_MS);
            }
        } catch (Exception ignored) {
        }
    }

    private void releaseSignWakeLock() {
        try {
            if (signWakeLock != null && signWakeLock.isHeld()) {
                signWakeLock.release();
            }
        } catch (Exception ignored) {
        }
    }

    private void stopSignWatchInternal() {
        signWatchActive = false;
        if (handler != null) {
            handler.removeCallbacks(signPollRunnable);
        }
        releaseSignWakeLock();
        if (active) {
            updateOngoingNotification();
            return;
        }
        cancelNotification(NOTIF_ID_ONGOING);
        if (isForegroundStarted) {
            try {
                stopForeground(true);
            } catch (Exception ignored) {
            }
            isForegroundStarted = false;
        }
        stopSelf();
    }

    private boolean hasLocationPermission() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true;
        return checkSelfPermission(android.Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    private void registerLocationListeners() {
        if (locationManager == null || !hasLocationPermission()) return;
        try {
            locationManager.removeUpdates(this);
        } catch (Exception ignored) {
        }
        try {
            if (locationManager.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
                locationManager.requestLocationUpdates(LocationManager.GPS_PROVIDER, 5000L, 8f, this, Looper.getMainLooper());
            }
        } catch (SecurityException | IllegalArgumentException ignored) {
        }
    }

    private void stopTripInternal() {
        active = false;
        if (handler != null) {
            handler.removeCallbacks(tickRunnable);
        }
        if (locationManager != null) {
            try {
                locationManager.removeUpdates(this);
            } catch (Exception ignored) {
            }
        }
        cancelNotification(NOTIF_ID_IDLE_ALERT);
        if (signWatchActive) {
            updateSignWatchNotification();
            return;
        }
        cancelNotification(NOTIF_ID_ONGOING);
        if (isForegroundStarted) {
            try {
                stopForeground(true);
            } catch (Exception ignored) {
            }
            isForegroundStarted = false;
        }
        stopSelf();
    }

    private Notification buildSignWatchNotification() {
        String title = signWatchTotalCount > 0
                ? String.format(Locale.US, "⏳ ממתין לחתימות (%d/%d חתמו)", signWatchSignedCount, signWatchTotalCount)
                : "⏳ ממתין לחתימות צוות...";

        String text;
        if (signWatchStatusMsg != null && !signWatchStatusMsg.isEmpty()) {
            text = signWatchStatusMsg;
        } else {
            text = (signWatchRoute != null && !signWatchRoute.isEmpty() ? signWatchRoute + " • " : "")
                    + "נבדק ברקע גם במסך נעול";
        }

        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);

        Intent openAppIntent = new Intent(this, MainActivity.class);
        openAppIntent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        if (signWatchTicketUrl != null && !signWatchTicketUrl.isEmpty()) {
            openAppIntent.putExtra("ticketUrl", signWatchTicketUrl);
        }
        PendingIntent contentPi = PendingIntent.getActivity(this, 4401, openAppIntent, piFlags);

        Intent stopWatchIntent = new Intent(this, TripForegroundService.class);
        stopWatchIntent.setAction(ACTION_STOP_SIGN_WATCH);
        PendingIntent stopWatchPi = PendingIntent.getService(this, 4402, stopWatchIntent, piFlags);

        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(this, CHANNEL_ONGOING)
                : new Notification.Builder(this);

        builder.setSmallIcon(android.R.drawable.ic_popup_sync)
                .setContentTitle(title)
                .setContentText(text)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setUsesChronometer(true)
                .setWhen(signWatchStartMs > 0 ? signWatchStartMs : System.currentTimeMillis())
                .setContentIntent(contentPi)
                .addAction(new Notification.Action.Builder(0, "⏹️ עצור בדיקה", stopWatchPi).build());

        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            builder.setPriority(Notification.PRIORITY_LOW);
        }

        return builder.build();
    }

    private void updateSignWatchNotification() {
        if (!signWatchActive || active) return;
        postNotificationSafe(NOTIF_ID_ONGOING, buildSignWatchNotification());
    }

    private static String normalizeDigits(String raw) {
        return raw == null ? "" : raw.replaceAll("[^0-9]", "");
    }

    private void pollSmartBaseSignaturesAsync() {
        final String apiUrl = signWatchApiUrl;
        if (apiUrl == null || !apiUrl.startsWith("https://smartbase.digital.idf.il/")) {
            return;
        }
        signWatchPollInFlight = true;
        Thread t = new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                String cookies = "";
                try {
                    cookies = CookieManager.getInstance().getCookie("https://smartbase.digital.idf.il");
                } catch (Exception ignored) {
                }

                URL url = new URL(apiUrl);
                conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod("POST");
                conn.setConnectTimeout(8000);
                conn.setReadTimeout(8000);
                conn.setDoOutput(true);
                conn.setUseCaches(false);
                conn.setRequestProperty("Content-Type", "application/json");
                conn.setRequestProperty("Accept", "application/json, text/plain, */*");
                conn.setRequestProperty("Origin", "https://smartbase.digital.idf.il");
                conn.setRequestProperty("Referer", "https://smartbase.digital.idf.il/");
                if (cookies != null && !cookies.isEmpty()) {
                    conn.setRequestProperty("Cookie", cookies);
                }
                if (signWatchAuthHeader != null && !signWatchAuthHeader.isEmpty()) {
                    conn.setRequestProperty("Authorization", signWatchAuthHeader);
                }
                if (signWatchUserAgent != null && !signWatchUserAgent.isEmpty()) {
                    conn.setRequestProperty("User-Agent", signWatchUserAgent);
                }

                String bodyStr = (signWatchRequestBody != null && !signWatchRequestBody.isEmpty())
                        ? signWatchRequestBody : "{}";
                byte[] bytes = bodyStr.getBytes(StandardCharsets.UTF_8);
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(bytes);
                }

                int code = conn.getResponseCode();
                if (code == 200 || code == 201) {
                    StringBuilder sb = new StringBuilder();
                    try (InputStream is = conn.getInputStream();
                         BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))) {
                        String line;
                        while ((line = br.readLine()) != null) {
                            sb.append(line);
                        }
                    }

                    JSONArray arr = new JSONArray(sb.toString());
                    long targetIdNum = 0L;
                    try {
                        String cleanTid = normalizeDigits(signWatchTicketId);
                        if (!cleanTid.isEmpty()) targetIdNum = Long.parseLong(cleanTid);
                    } catch (Exception ignored) {
                    }
                    String targetPlateClean = normalizeDigits(signWatchPlate);

                    JSONObject matched = null;
                    if (targetIdNum > 0) {
                        for (int i = 0; i < arr.length(); i++) {
                            JSONObject m = arr.optJSONObject(i);
                            if (m != null && m.optLong("id", 0L) == targetIdNum) {
                                matched = m;
                                break;
                            }
                        }
                    }
                    if (matched == null && !targetPlateClean.isEmpty()) {
                        for (int i = 0; i < arr.length(); i++) {
                            JSONObject m = arr.optJSONObject(i);
                            if (m == null) continue;
                            int st = m.has("missionStatusId") ? m.optInt("missionStatusId", 0) : m.optInt("mission_status_id", 0);
                            String endT = m.isNull("endTime") ? "" : m.optString("endTime", "").trim();
                            String pClean = normalizeDigits(m.optString("plateNumber", ""));
                            if (st != 4 && endT.isEmpty() && targetPlateClean.equals(pClean)) {
                                matched = m;
                                break;
                            }
                        }
                    }
                    if (matched == null) {
                        for (int i = 0; i < arr.length(); i++) {
                            JSONObject m = arr.optJSONObject(i);
                            if (m == null) continue;
                            int st = m.has("missionStatusId") ? m.optInt("missionStatusId", 0) : m.optInt("mission_status_id", 0);
                            String endT = m.isNull("endTime") ? "" : m.optString("endTime", "").trim();
                            if (st != 4 && endT.isEmpty()) {
                                matched = m;
                                break;
                            }
                        }
                    }

                    if (matched != null) {
                        long mId = matched.optLong("id", 0L);
                        int mStatusId = matched.has("missionStatusId")
                                ? matched.optInt("missionStatusId", 0)
                                : matched.optInt("mission_status_id", 0);
                        String mEndTime = matched.isNull("endTime") ? "" : matched.optString("endTime", "").trim();
                        int mCurrOdo = matched.optInt("currKilometrage", 0);
                        String mPlate = matched.optString("plateNumber", "").trim();

                        String extractedRoute = signWatchRoute;
                        if (extractedRoute == null || extractedRoute.isEmpty()) {
                            JSONArray stations = matched.optJSONArray("stations");
                            if (stations != null && stations.length() > 0) {
                                StringBuilder rsb = new StringBuilder();
                                for (int s = 0; s < stations.length(); s++) {
                                    JSONObject stObj = stations.optJSONObject(s);
                                    if (stObj == null) continue;
                                    String desc = stObj.optString("description", "").trim();
                                    if (!desc.isEmpty()) {
                                        if (rsb.length() > 0) rsb.append(" ◄ ");
                                        rsb.append(desc);
                                    }
                                }
                                extractedRoute = rsb.toString();
                            }
                        }

                        if (mStatusId == 4 || !mEndTime.isEmpty()) {
                            if (handler != null) {
                                handler.post(this::stopSignWatchInternal);
                            }
                            return;
                        }

                        JSONArray officials = matched.optJSONArray("officials");
                        int total = 0;
                        int signed = 0;
                        if (officials != null) {
                            total = officials.length();
                            for (int o = 0; o < officials.length(); o++) {
                                JSONObject off = officials.optJSONObject(o);
                                if (off != null && off.optBoolean("isSigned", false)) {
                                    signed++;
                                }
                            }
                        }

                        signWatchSignedCount = signed;
                        signWatchTotalCount = total;
                        signWatchStatusMsg = "";

                        boolean allSigned = (total > 0 && signed == total) || (mStatusId == 2 && mEndTime.isEmpty());
                        if (allSigned) {
                            final String finalUrl = mId > 0
                                    ? ("https://smartbase.digital.idf.il/#/task/" + mId)
                                    : signWatchTicketUrl;
                            final String finalRoute = extractedRoute != null ? extractedRoute : "";
                            final String finalPlate = !mPlate.isEmpty() ? mPlate : (signWatchPlate != null ? signWatchPlate : "");
                            final int finalOdo = signWatchStartOdo > 0 ? signWatchStartOdo : mCurrOdo;
                            final String finalTid = mId > 0 ? String.valueOf(mId) : signWatchTicketId;

                            if (handler != null) {
                                handler.post(() -> {
                                    if (!signWatchActive) return;
                                    signWatchActive = false;
                                    handler.removeCallbacks(signPollRunnable);
                                    releaseSignWakeLock();
                                    showAllSignedNotification(TripForegroundService.this, finalRoute, finalPlate, finalUrl);
                                    startTripInternal(finalRoute, finalPlate, finalOdo, finalUrl, finalTid);
                                });
                            }
                        } else {
                            if (handler != null) {
                                handler.post(() -> {
                                    if (signWatchActive) updateSignWatchNotification();
                                });
                            }
                        }
                    }
                } else if (code == 401 || code == 403) {
                    signWatchStatusMsg = "נדרש רענון באפליקציה";
                    if (handler != null) {
                        handler.post(() -> {
                            if (signWatchActive) updateSignWatchNotification();
                        });
                    }
                }
            } catch (Exception ignored) {
            } finally {
                signWatchPollInFlight = false;
                if (conn != null) {
                    conn.disconnect();
                }
            }
        });
        t.setDaemon(true);
        t.start();
    }

    @Override
    public void onLocationChanged(Location loc) {
        if (!active || loc == null) return;
        fixesReceived++;

        float accuracy = loc.hasAccuracy() ? Math.max(0f, loc.getAccuracy()) : 0f;
        if (loc.hasAccuracy() && accuracy > MAX_ACCURACY_METERS) {
            fixesRejectedAccuracy++;
            return;
        }

        boolean hasSpeed = loc.hasSpeed() && !Float.isNaN(loc.getSpeed()) && loc.getSpeed() >= 0f;

        if (lastValidLoc == null) {
            if (hasSpeed) {
                lowSpeedStreak = loc.getSpeed() < LOW_SPEED_THRESHOLD_MPS ? lowSpeedStreak + 1 : 0;
            }
            lastValidLoc = loc;
            stationaryAnchorLoc = loc;
            consecutiveRejectedDist = 0;
            return;
        }

        float dist = lastValidLoc.distanceTo(loc);
        double rawDtSec = (loc.getTime() - lastValidLoc.getTime()) / 1000.0;
        double dtSec = Math.max(1.0, rawDtSec);

        // Missing speed is treated as unknown; fall back to computed dist/time speed and never reset streak on unknown
        Double effectiveSpeed = hasSpeed
                ? (double) loc.getSpeed()
                : (rawDtSec > 0.0 ? (dist / rawDtSec) : null);

        if (effectiveSpeed != null) {
            if (effectiveSpeed < LOW_SPEED_THRESHOLD_MPS) {
                lowSpeedStreak++;
            } else {
                lowSpeedStreak = 0;
            }
        }

        if (lowSpeedStreak >= LOW_SPEED_STANDSTILL_FIXES) {
            fixesRejectedStationary++;
            return;
        }

        // Reject teleport spikes (>1.5 km jump or >200 km/h), but re-anchor after a plausible gap or N consecutive rejections
        if (dist > MAX_SEGMENT_METERS || (dist / dtSec) > MAX_SPEED_MPS) {
            consecutiveRejectedDist++;
            boolean plausibleGapOverLimit = dist > MAX_SEGMENT_METERS && (dist / dtSec) <= MAX_SPEED_MPS;
            if (plausibleGapOverLimit || consecutiveRejectedDist >= REANCHOR_REJECTED_FIXES) {
                lastValidLoc = loc;
                consecutiveRejectedDist = 0;
            }
            return;
        }
        consecutiveRejectedDist = 0;

        // Reject stationary GPS jitter
        float stationaryFloor = Math.max(MIN_STATIONARY_METERS, accuracy);
        if (dist < stationaryFloor) {
            fixesRejectedStationary++;
            return;
        }

        totalMeters += dist;
        metersAdded += dist;
        lastValidLoc = loc;

        if (stationaryAnchorLoc == null) {
            stationaryAnchorLoc = loc;
        }
        if (stationaryAnchorLoc.distanceTo(loc) >= 60f || (effectiveSpeed != null && effectiveSpeed >= 2.5)) {
            stationaryAnchorLoc = loc;
            lastMoveMs = System.currentTimeMillis();
            if (idleAlertShown) {
                idleAlertShown = false;
                cancelNotification(NOTIF_ID_IDLE_ALERT);
            }
        }

        updateOngoingNotification();
    }

    @Override
    public void onStatusChanged(String provider, int status, Bundle extras) {
    }

    @Override
    public void onProviderEnabled(String provider) {
    }

    @Override
    public void onProviderDisabled(String provider) {
    }

    private int computeEstimatedOdo() {
        double km = totalMeters / 1000.0;
        return startOdo > 0 ? startOdo + (int) Math.ceil(Math.max(0.0, km)) : 0;
    }

    private Notification buildOngoingNotification() {
        double km = totalMeters / 1000.0;
        int estOdo = computeEstimatedOdo();

        String title = String.format(Locale.US, "🚗 בנסיעה • +%.1f ק\"מ", km);
        if (estOdo > 0) {
            title += " | מד: " + estOdo;
        }

        String text = (route != null && !route.isEmpty() ? route : "כרטיס עבודה פעיל")
                + (plate != null && !plate.isEmpty() ? " • רכב " + plate : "");

        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);

        Intent openAppIntent = new Intent(this, MainActivity.class);
        openAppIntent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent contentPi = PendingIntent.getActivity(this, 4201, openAppIntent, piFlags);

        Intent quickCloseIntent = new Intent(this, MainActivity.class);
        quickCloseIntent.setAction(ACTION_QUICK_CLOSE);
        quickCloseIntent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        quickCloseIntent.putExtra("estimatedOdo", estOdo);
        quickCloseIntent.putExtra("ticketUrl", ticketUrl);
        PendingIntent quickClosePi = PendingIntent.getActivity(this, 4202, quickCloseIntent, piFlags);

        Intent stopIntent = new Intent(this, TripForegroundService.class);
        stopIntent.setAction(ACTION_STOP_TRIP);
        PendingIntent stopPi = PendingIntent.getService(this, 4203, stopIntent, piFlags);

        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(this, CHANNEL_ONGOING)
                : new Notification.Builder(this);

        builder.setSmallIcon(android.R.drawable.ic_menu_directions)
                .setContentTitle(title)
                .setContentText(text)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setUsesChronometer(true)
                .setWhen(tripStartMs > 0 ? tripStartMs : System.currentTimeMillis())
                .setContentIntent(contentPi)
                .addAction(new Notification.Action.Builder(0, "🏁 סגירה מהירה", quickClosePi).build())
                .addAction(new Notification.Action.Builder(0, "⏹️ הפסק מעקב", stopPi).build());

        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            builder.setPriority(Notification.PRIORITY_LOW);
        }

        return builder.build();
    }

    private void updateOngoingNotification() {
        if (!active) return;
        postNotificationSafe(NOTIF_ID_ONGOING, buildOngoingNotification());
    }

    private void showIdleReminderNotification() {
        ensureNotificationChannels(this);
        double km = totalMeters / 1000.0;
        int estOdo = computeEstimatedOdo();

        String text = String.format(Locale.US, "הרכב ללא תנועה 30 דק'. מרחק: %.1f ק\"מ", km);
        if (estOdo > 0) {
            text += " • מד משוער: " + estOdo;
        }

        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);

        Intent closeIntent = new Intent(this, MainActivity.class);
        closeIntent.setAction(ACTION_QUICK_CLOSE);
        closeIntent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        closeIntent.putExtra("estimatedOdo", estOdo);
        closeIntent.putExtra("ticketUrl", ticketUrl);
        PendingIntent closePi = PendingIntent.getActivity(this, 4301, closeIntent, piFlags);

        Intent snoozeIntent = new Intent(this, TripForegroundService.class);
        snoozeIntent.setAction(ACTION_SNOOZE_IDLE);
        PendingIntent snoozePi = PendingIntent.getService(this, 4302, snoozeIntent, piFlags);

        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(this, CHANNEL_ALERTS)
                : new Notification.Builder(this);

        builder.setSmallIcon(android.R.drawable.ic_dialog_alert)
                .setContentTitle("⏸️ עברו 30 דקות עצירה — לסגור כרטיס?")
                .setContentText(text)
                .setStyle(new Notification.BigTextStyle().bigText(text))
                .setContentIntent(closePi)
                .setAutoCancel(true)
                .addAction(new Notification.Action.Builder(0, "🏁 סגור כרטיס", closePi).build())
                .addAction(new Notification.Action.Builder(0, "⏱️ הזכר בעוד 15 דק'", snoozePi).build());

        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            builder.setPriority(Notification.PRIORITY_HIGH);
            builder.setDefaults(Notification.DEFAULT_ALL);
        }

        postNotificationSafe(NOTIF_ID_IDLE_ALERT, builder.build());
    }

    private void postNotificationSafe(int id, Notification notif) {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            try {
                nm.notify(id, notif);
            } catch (SecurityException ignored) {
            }
        }
    }

    private void cancelNotification(int id) {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.cancel(id);
        }
    }

    @Override
    public void onDestroy() {
        // the service is gone (also when stopped via stopService): the trip can no longer be active
        active = false;
        signWatchActive = false;
        isForegroundStarted = false;
        cancelNotification(NOTIF_ID_IDLE_ALERT);
        cancelNotification(NOTIF_ID_ONGOING);
        if (handler != null) {
            handler.removeCallbacks(tickRunnable);
            handler.removeCallbacks(signPollRunnable);
        }
        releaseSignWakeLock();
        if (locationManager != null) {
            try {
                locationManager.removeUpdates(this);
            } catch (Exception ignored) {
            }
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
