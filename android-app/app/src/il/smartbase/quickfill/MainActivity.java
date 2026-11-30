package il.smartbase.quickfill;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Message;
import android.view.ViewGroup;
import android.view.Window;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

public class MainActivity extends Activity {

    private static final String START_URL = "https://smartbase.digital.idf.il/#/home/requests";
    private static final String SIMULATOR_URL = "file:///android_asset/simulator.html";
    private static final String OTA_MANIFEST_URL = "https://raw.githubusercontent.com/akunh1211/smartbase-quickfill/release/ota/latest.json";
    private static final int OTA_MANIFEST_MAX_BYTES = 64 * 1024;
    private static final int OTA_SCRIPT_MAX_BYTES = 5 * 1024 * 1024;
    private static final String PREFS_NAME = "sb_quickfill_prefs";
    private static final String OTA_FILE_NAME = "quickfill_latest.js";
    private static final int REQ_TRIP_PERMS = 1001;
    private static final int REQ_NOTIF_PERM = 1002;

    private FrameLayout root;
    private WebView webView;
    private WebView popupWebView;
    private String pendingTripStartJson = null;
    private String cachedUserAgent = "";
    private boolean hasPendingQuickClose = false;
    private int pendingQuickCloseOdo = 0;
    private String pendingQuickCloseUrl = "";

    public class AndroidStorageBridge {
        private final Context context;
        private final SharedPreferences prefs;

        AndroidStorageBridge(Context ctx) {
            this.context = ctx;
            this.prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        }

        @JavascriptInterface
        public String get(String key) {
            return prefs.getString(key, "");
        }

        @JavascriptInterface
        public void set(String key, String value) {
            prefs.edit().putString(key, value).apply();
        }

        @JavascriptInterface
        public void copyText(String text) {
            ClipboardManager cm = (ClipboardManager) context.getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm != null) {
                cm.setPrimaryClip(ClipData.newPlainText("SmartBase", text));
            }
        }
    }

    public class AndroidTripBridge {
        @JavascriptInterface
        public boolean isAndroidApp() {
            return true;
        }

        @JavascriptInterface
        public void startTrip(String json) {
            runOnUiThread(() -> {
                if ((!hasLocationPermission() || !hasNotificationPermission()) && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    pendingTripStartJson = json;
                    requestTripPermissionsInternal();
                    return;
                }
                launchTripServiceFromJson(json);
            });
        }

        @JavascriptInterface
        public void stopTrip() {
            Intent i = new Intent(MainActivity.this, TripForegroundService.class);
            i.setAction(TripForegroundService.ACTION_STOP_TRIP);
            startService(i);
        }

        @JavascriptInterface
        public String getTripState() {
            return TripForegroundService.getTripStateJson();
        }

        @JavascriptInterface
        public void startSignWatch(String json) {
            try {
                CookieManager.getInstance().flush();
            } catch (Exception ignored) {
            }
            String ticketId = "";
            String plate = "";
            String route = "";
            int startOdo = 0;
            String ticketUrl = "";
            String apiUrl = "";
            String authHeader = "";
            String requestBody = "{}";
            try {
                if (json != null && !json.isEmpty()) {
                    JSONObject obj = new JSONObject(json);
                    ticketId = obj.optString("ticketId", "");
                    plate = obj.optString("plate", "");
                    route = obj.optString("route", "");
                    startOdo = obj.optInt("startOdo", 0);
                    ticketUrl = obj.optString("ticketUrl", "");
                    apiUrl = obj.optString("apiUrl", "");
                    authHeader = obj.optString("authHeader", "");
                    requestBody = obj.optString("requestBody", "{}");
                }
            } catch (Exception ignored) {
            }

            Intent i = new Intent(MainActivity.this, TripForegroundService.class);
            i.setAction(TripForegroundService.ACTION_START_SIGN_WATCH);
            i.putExtra("ticketId", ticketId);
            i.putExtra("plate", plate);
            i.putExtra("route", route);
            i.putExtra("startOdo", startOdo);
            i.putExtra("ticketUrl", ticketUrl);
            i.putExtra("apiUrl", apiUrl);
            i.putExtra("authHeader", authHeader);
            i.putExtra("requestBody", requestBody);
            i.putExtra("userAgent", cachedUserAgent != null ? cachedUserAgent : "");

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                try {
                    startForegroundService(i);
                } catch (Exception e) {
                    try {
                        startService(i);
                    } catch (Exception ignored) {
                    }
                }
            } else {
                startService(i);
            }
        }

        @JavascriptInterface
        public void stopSignWatch() {
            Intent i = new Intent(MainActivity.this, TripForegroundService.class);
            i.setAction(TripForegroundService.ACTION_STOP_SIGN_WATCH);
            try {
                startService(i);
            } catch (Exception ignored) {
            }
        }

        @JavascriptInterface
        public String getSignWatchState() {
            return TripForegroundService.getSignWatchStateJson();
        }

        @JavascriptInterface
        public void setSigAlert(String json) {
            String apiUrl = "", body = "{}", myId = "", ignoreId = "", auth = "";
            try {
                JSONObject o = new JSONObject(json == null ? "{}" : json);
                apiUrl = o.optString("apiUrl", "");
                body = o.optString("requestBody", "{}");
                myId = o.optString("myId", "").replaceAll("[^0-9]", "");
                ignoreId = o.optString("ignoreTicketId", "");
                auth = o.optString("authHeader", "");
            } catch (Exception ignored) {
            }
            if (apiUrl != null && !apiUrl.isEmpty() && !apiUrl.startsWith("https://smartbase.digital.idf.il/")) apiUrl = "";
            try {
                CookieManager.getInstance().flush();
            } catch (Exception ignored) {
            }
            SigAlertService.saveConfig(MainActivity.this, apiUrl, body, myId, ignoreId, auth, cachedUserAgent);
            if (Build.VERSION.SDK_INT >= 33 &&
                    checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                runOnUiThread(() -> requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIF_PERM));
            }
            if (SigAlertService.hasConfig(MainActivity.this)) startSigAlertService(true);
        }

        @JavascriptInterface
        public void notifyText(String title, String text) {
            SigAlertService.postNote(MainActivity.this, 4013, title, text);
        }

        @JavascriptInterface
        public String getSigAlertDiag() {
            return SigAlertService.getDiag();
        }

        @JavascriptInterface
        public void notifySignPending(String ticketUrl) {
            TripForegroundService.showAllSignedNotification(MainActivity.this, "", "", ticketUrl);
        }

        @JavascriptInterface
        public void notifyAllSigned(String route, String plate, String ticketUrl) {
            TripForegroundService.showAllSignedNotification(MainActivity.this, route, plate, ticketUrl);
        }

        @JavascriptInterface
        public void simulateAddKm(double km) {
            Intent i = new Intent(MainActivity.this, TripForegroundService.class);
            i.setAction(TripForegroundService.ACTION_ADD_SIM_KM);
            i.putExtra("km", km);
            startService(i);
        }

        @JavascriptInterface
        public void simulateIdleAlert() {
            Intent i = new Intent(MainActivity.this, TripForegroundService.class);
            i.setAction(TripForegroundService.ACTION_TRIGGER_SIM_IDLE);
            startService(i);
        }

        @JavascriptInterface
        public void openSimulator() {
            runOnUiThread(() -> {
                if (webView != null) webView.loadUrl(SIMULATOR_URL);
            });
        }

        @JavascriptInterface
        public void openRealSmartBase() {
            runOnUiThread(() -> {
                if (webView != null) webView.loadUrl(START_URL);
            });
        }

        @JavascriptInterface
        public void requestTripPermissions() {
            runOnUiThread(() -> requestTripPermissionsInternal());
        }

        @JavascriptInterface
        public String getPermissionsStatus() {
            JSONObject obj = new JSONObject();
            try {
                obj.put("location", hasLocationPermission());
                obj.put("notifications", hasNotificationPermission());
            } catch (Exception ignored) {
            }
            return obj.toString();
        }
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        Window win = getWindow();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            win.setStatusBarColor(0xFF4F46E5);
        }

        root = new FrameLayout(this);
        root.setFitsSystemWindows(true);
        root.setLayoutParams(new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
        ));

        webView = new WebView(this);
        webView.setLayoutParams(new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
        ));
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            // no system autofill / password-manager popups over the text fields (they steal focus and hide the keyboard)
            webView.setImportantForAutofill(android.view.View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        }
        root.addView(webView);
        setContentView(root);

        TripForegroundService.ensureNotificationChannels(this);
        if (!hasLocationPermission() || !hasNotificationPermission()) {
            requestTripPermissionsInternal();
        }

        configureWebView();
        startOtaScriptSync();
        boolean loadedFromIntent = handleIncomingIntent(getIntent());
        SigAlertService.renew(this);
        if (SigAlertService.hasConfig(this)) startSigAlertService(true);
        if (!loadedFromIntent) webView.loadUrl(START_URL);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIncomingIntent(intent);
    }

    @Override
    protected void onResume() {
        super.onResume();
        SigAlertService.renew(this);
        if (SigAlertService.hasConfig(this)) startSigAlertService(true);
    }

    private void startSigAlertService(boolean on) {
        try {
            Intent i = new Intent(this, SigAlertService.class);
            i.setAction(on ? SigAlertService.ACTION_ON : SigAlertService.ACTION_OFF);
            if (on && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                startForegroundService(i);
            } else {
                startService(i);
            }
        } catch (Exception ignored) {
        }
    }

    private boolean handleIncomingIntent(Intent intent) {
        if (intent == null) return false;
        String action = intent.getAction();
        if (TripForegroundService.ACTION_QUICK_CLOSE.equals(action)) {
            int estOdo = intent.getIntExtra("estimatedOdo", 0);
            String tUrl = intent.getStringExtra("ticketUrl");
            hasPendingQuickClose = true;
            pendingQuickCloseOdo = estOdo;
            pendingQuickCloseUrl = tUrl != null ? tUrl : "";
            dispatchPendingQuickClose();
            return false;
        } else if (intent.hasExtra("ticketUrl")) {
            String tUrl = intent.getStringExtra("ticketUrl");
            if (tUrl != null && !tUrl.isEmpty() && webView != null) {
                String cur = webView.getUrl();
                if (cur == null || !cur.equals(tUrl)) {
                    webView.loadUrl(tUrl);
                }
                return true;
            }
        }
        return false;
    }

    private void dispatchPendingQuickClose() {
        if (!hasPendingQuickClose || webView == null) return;
        String safeUrl = JSONObject.quote(pendingQuickCloseUrl != null ? pendingQuickCloseUrl : "");
        String js = "if(typeof window.__SMARTBASE_QUICK_CLOSE__==='function'){window.__SMARTBASE_QUICK_CLOSE__("
                + pendingQuickCloseOdo + "," + safeUrl + ");}";
        webView.evaluateJavascript(js, value -> {
            // Keep pending if page had not mounted handler yet; onPageFinished will clear once invoked
        });
    }

    private boolean hasLocationPermission() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true;
        return checkSelfPermission(android.Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }





    private boolean hasNotificationPermission() {
        if (Build.VERSION.SDK_INT < 33) return true;
        return checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
    }

    private void requestTripPermissionsInternal() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return;
        List<String> needed = new ArrayList<>();
        if (checkSelfPermission(android.Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            needed.add(android.Manifest.permission.ACCESS_FINE_LOCATION);
            // Android 12+ ignores a FINE-only request: ask for COARSE together so the precise-location prompt shows
            if (!needed.contains(android.Manifest.permission.ACCESS_COARSE_LOCATION)) needed.add(android.Manifest.permission.ACCESS_COARSE_LOCATION);
        }
        if (!needed.contains(android.Manifest.permission.ACCESS_COARSE_LOCATION)
                && checkSelfPermission(android.Manifest.permission.ACCESS_COARSE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            needed.add(android.Manifest.permission.ACCESS_COARSE_LOCATION);
        }
        if (Build.VERSION.SDK_INT >= 33 &&
                checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            needed.add(android.Manifest.permission.POST_NOTIFICATIONS);
        }
        if (!needed.isEmpty()) {
            requestPermissions(needed.toArray(new String[0]), REQ_TRIP_PERMS);
        }
    }

    private void launchTripServiceFromJson(String json) {
        String route = "";
        String plate = "";
        int startOdo = 0;
        String ticketUrl = "";
        String ticketId = "";
        try {
            if (json != null && !json.isEmpty()) {
                JSONObject obj = new JSONObject(json);
                route = obj.optString("route", "");
                plate = obj.optString("plate", "");
                startOdo = obj.optInt("startOdo", 0);
                ticketUrl = obj.optString("ticketUrl", "");
                ticketId = obj.optString("ticketId", "");
            }
        } catch (Exception ignored) {
        }

        Intent i = new Intent(MainActivity.this, TripForegroundService.class);
        i.setAction(TripForegroundService.ACTION_START_TRIP);
        i.putExtra("route", route);
        i.putExtra("plate", plate);
        i.putExtra("startOdo", startOdo);
        i.putExtra("ticketUrl", ticketUrl);
        i.putExtra("ticketId", ticketId);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && hasLocationPermission()) {
            startForegroundService(i);
        } else {
            startService(i);
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_TRIP_PERMS && pendingTripStartJson != null) {
            String json = pendingTripStartJson;
            pendingTripStartJson = null;
            launchTripServiceFromJson(json);
        }
    }

    private void configureWebView() {
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setAllowFileAccessFromFileURLs(true);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setJavaScriptCanOpenWindowsAutomatically(true);
        settings.setSupportMultipleWindows(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);

        // Remove "; wv" token so SmartBase & OAuth login treat WebView identically to Chrome Android
        String ua = settings.getUserAgentString();
        if (ua != null) {
            ua = ua.replace("; wv", "");
            settings.setUserAgentString(ua);
            cachedUserAgent = ua;
        }

        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(webView, true);

        webView.addJavascriptInterface(new AndroidStorageBridge(this), "AndroidStorage");
        webView.addJavascriptInterface(new AndroidTripBridge(), "AndroidTrip");
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, Message resultMsg) {
                // Real in-app popup WebView so OAuth/SSO popups keep window.opener and cookies intact
                if (popupWebView != null) {
                    root.removeView(popupWebView);
                    popupWebView.destroy();
                }
                popupWebView = new WebView(MainActivity.this);
                popupWebView.setLayoutParams(new FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT
                ));
                WebSettings ps = popupWebView.getSettings();
                ps.setJavaScriptEnabled(true);
                ps.setDomStorageEnabled(true);
                ps.setJavaScriptCanOpenWindowsAutomatically(true);
                ps.setUserAgentString(settings.getUserAgentString());
                CookieManager.getInstance().setAcceptThirdPartyCookies(popupWebView, true);

                popupWebView.setWebViewClient(new WebViewClient() {
                    @Override
                    public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                        Uri u = req.getUrl();
                        String s = u.getScheme() != null ? u.getScheme().toLowerCase() : "";
                        return !("http".equals(s) || "https".equals(s));
                    }
                });
                popupWebView.setWebChromeClient(new WebChromeClient() {
                    @Override
                    public void onCloseWindow(WebView window) {
                        closePopupWebView();
                    }
                });

                root.addView(popupWebView);
                WebView.WebViewTransport transport = (WebView.WebViewTransport) resultMsg.obj;
                transport.setWebView(popupWebView);
                resultMsg.sendToTarget();
                return true;
            }
        });

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String scheme = uri.getScheme() != null ? uri.getScheme().toLowerCase() : "";
                String host = uri.getHost() != null ? uri.getHost().toLowerCase() : "";

                // Keep ALL http/https pages (including IDF SSO / Azure / B2C / gov.il login redirects) inside WebView!
                if ("http".equals(scheme) || "https".equals(scheme) || "file".equals(scheme)) {
                    if ("wa.me".equals(host) || host.endsWith("whatsapp.com")) {
                        try {
                            startActivity(new Intent(Intent.ACTION_VIEW, uri));
                            return true;
                        } catch (Exception ignored) {
                        }
                    }
                    return false;
                }
                // Non-http schemes (tel:, mailto:, whatsapp:, intent:, etc.)
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (Exception ignored) {
                }
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                injectIfSmartBase(url);
            }

            @Override
            public void doUpdateVisitedHistory(WebView view, String url, boolean isReload) {
                super.doUpdateVisitedHistory(view, url, isReload);
                injectIfSmartBase(url);
            }
        });
    }

    private void injectIfSmartBase(String url) {
        if (url == null) return;
        String lower = url.toLowerCase();
        if (!lower.contains("smartbase.digital.idf.il") && !lower.contains("smartbase") && !lower.contains("simulator.html")) {
            return;
        }
        String script = loadBestScript();
        if (script != null && !script.isEmpty()) {
            webView.evaluateJavascript(script, v -> {
                if (hasPendingQuickClose) {
                    dispatchPendingQuickClose();
                    hasPendingQuickClose = false;
                }
            });
        }
    }

    static int[] parseScriptVersion(String content) {
        if (content == null) return new int[]{0, 0, 0};
        String marker = "const SCRIPT_VERSION = '";
        int idx = content.indexOf(marker);
        if (idx == -1) return new int[]{0, 0, 0};
        int start = idx + marker.length();
        int end = content.indexOf("'", start);
        if (end == -1 || end - start > 20) return new int[]{0, 0, 0};
        String[] parts = content.substring(start, end).split("\\.");
        int[] ver = new int[]{0, 0, 0};
        for (int i = 0; i < Math.min(3, parts.length); i++) {
            try {
                ver[i] = Integer.parseInt(parts[i].replaceAll("[^0-9]", ""));
            } catch (Exception ignored) {
            }
        }
        return ver;
    }

    static int[] parseVersionStringStrict(String raw) {
        if (raw == null) return null;
        String trimmed = raw.trim();
        if (trimmed.isEmpty() || trimmed.length() > 20) return null;
        String[] parts = trimmed.split("\\.", -1);
        if (parts.length < 2 || parts.length > 3) return null;
        int[] ver = new int[]{0, 0, 0};
        for (int i = 0; i < parts.length; i++) {
            if (parts[i].isEmpty() || !parts[i].matches("[0-9]+")) {
                return null;
            }
            try {
                ver[i] = Integer.parseInt(parts[i]);
            } catch (NumberFormatException e) {
                return null;
            }
        }
        return ver;
    }

    static int compareVersions(int[] a, int[] b) {
        for (int i = 0; i < 3; i++) {
            if (a[i] != b[i]) return Integer.compare(a[i], b[i]);
        }
        return 0;
    }

    static boolean isValidSha256Hex(String s) {
        if (s == null || s.length() != 64) return false;
        for (int i = 0; i < 64; i++) {
            char c = s.charAt(i);
            boolean hex = (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f');
            if (!hex) return false;
        }
        return true;
    }

    static String sha256Hex(byte[] data) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        byte[] digest = md.digest(data);
        StringBuilder sb = new StringBuilder(digest.length * 2);
        for (byte b : digest) {
            sb.append(String.format(Locale.US, "%02x", b & 0xff));
        }
        return sb.toString();
    }

    static final class OtaManifest {
        final int[] version;
        final String url;
        final String sha256;
        final int minAppVersionCode;

        OtaManifest(int[] version, String url, String sha256, int minAppVersionCode) {
            this.version = version;
            this.url = url;
            this.sha256 = sha256;
            this.minAppVersionCode = minAppVersionCode;
        }
    }

    static OtaManifest parseOtaManifest(String json) {
        if (json == null || json.trim().isEmpty()) return null;
        try {
            JSONObject obj = new JSONObject(json);
            if (!obj.has("version") || obj.isNull("version")) return null;
            Object rawVer = obj.get("version");
            if (!(rawVer instanceof String)) return null;
            int[] ver = parseVersionStringStrict((String) rawVer);
            if (ver == null) return null;

            if (!obj.has("url") || obj.isNull("url")) return null;
            Object rawUrl = obj.get("url");
            if (!(rawUrl instanceof String)) return null;
            String urlStr = ((String) rawUrl).trim();
            URL parsedUrl = new URL(urlStr);
            if (!"https".equalsIgnoreCase(parsedUrl.getProtocol())
                    || parsedUrl.getHost() == null
                    || parsedUrl.getHost().isEmpty()) {
                return null;
            }

            if (!obj.has("sha256") || obj.isNull("sha256")) return null;
            Object rawSha = obj.get("sha256");
            if (!(rawSha instanceof String)) return null;
            String sha = ((String) rawSha).trim().toLowerCase(Locale.US);
            if (!isValidSha256Hex(sha)) return null;

            int minAppVersionCode = 0;
            if (obj.has("minAppVersionCode") && !obj.isNull("minAppVersionCode")) {
                Object rawMin = obj.get("minAppVersionCode");
                if (!(rawMin instanceof Number)) return null;
                minAppVersionCode = ((Number) rawMin).intValue();
                if (minAppVersionCode < 0) return null;
            }

            return new OtaManifest(ver, urlStr, sha, minAppVersionCode);
        } catch (Exception ignored) {
            return null;
        }
    }

    static boolean verifyOtaScript(byte[] scriptBytes, OtaManifest manifest, int[] currentVer) {
        if (scriptBytes == null || scriptBytes.length == 0 || manifest == null || currentVer == null) {
            return false;
        }
        if (compareVersions(manifest.version, currentVer) <= 0) {
            return false;
        }
        try {
            String actualSha = sha256Hex(scriptBytes);
            if (!MessageDigest.isEqual(
                    actualSha.getBytes(StandardCharsets.US_ASCII),
                    manifest.sha256.getBytes(StandardCharsets.US_ASCII))) {
                return false;
            }
            String content = new String(scriptBytes, StandardCharsets.UTF_8);
            if (!content.contains("__SMARTBASE_QUICKFILL_LOADED__")) {
                return false;
            }
            int[] remoteVer = parseScriptVersion(content);
            if (compareVersions(remoteVer, new int[]{0, 0, 0}) <= 0) {
                return false;
            }
            if (compareVersions(remoteVer, manifest.version) != 0) {
                return false;
            }
            return compareVersions(remoteVer, currentVer) > 0;
        } catch (Exception ignored) {
            return false;
        }
    }

    @SuppressWarnings("deprecation")
    private long getAppVersionCode() {
        try {
            PackageInfo pi = getPackageManager().getPackageInfo(getPackageName(), 0);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                return pi.getLongVersionCode();
            }
            return pi.versionCode;
        } catch (Exception ignored) {
            return -1;
        }
    }

    private String loadAssetScript() {
        try (InputStream is = getAssets().open("quickfill.js")) {
            return readAllUtf8(is);
        } catch (Exception ignored) {
            return "";
        }
    }

    private String loadBestScript() {
        String assetScript = loadAssetScript();
        int[] assetVer = parseScriptVersion(assetScript);

        File otaFile = new File(getFilesDir(), OTA_FILE_NAME);
        if (otaFile.exists() && otaFile.length() > 1000) {
            try (InputStream is = new FileInputStream(otaFile)) {
                String otaScript = readAllUtf8(is);
                int[] otaVer = parseScriptVersion(otaScript);
                if (compareVersions(otaVer, assetVer) >= 0) {
                    return otaScript;
                } else {
                    // Bundled APK script is newer than cached OTA file — purge stale cache!
                    otaFile.delete();
                }
            } catch (Exception ignored) {
            }
        }
        return assetScript;
    }

    private String readAllUtf8(InputStream is) throws Exception {
        BufferedReader reader = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8));
        StringBuilder sb = new StringBuilder();
        char[] buf = new char[4096];
        int n;
        while ((n = reader.read(buf)) != -1) {
            sb.append(buf, 0, n);
        }
        return sb.toString();
    }

    private byte[] httpGetBytes(String rawUrl, int maxBytes) {
        HttpURLConnection conn = null;
        try {
            String sep = rawUrl.contains("?") ? "&" : "?";
            URL url = new URL(rawUrl + sep + "t=" + System.currentTimeMillis());
            conn = (HttpURLConnection) url.openConnection();
            conn.setUseCaches(false);
            conn.setInstanceFollowRedirects(true);
            conn.setRequestProperty("Cache-Control", "no-cache, no-store, must-revalidate");
            conn.setRequestProperty("Pragma", "no-cache");
            conn.setConnectTimeout(5000);
            conn.setReadTimeout(10000);
            conn.setRequestMethod("GET");
            if (conn.getResponseCode() != 200) {
                return null;
            }
            try (InputStream is = conn.getInputStream();
                 ByteArrayOutputStream baos = new ByteArrayOutputStream()) {
                byte[] buf = new byte[8192];
                int total = 0;
                int n;
                while ((n = is.read(buf)) != -1) {
                    total += n;
                    if (total > maxBytes) {
                        return null;
                    }
                    baos.write(buf, 0, n);
                }
                return baos.toByteArray();
            }
        } catch (Exception ignored) {
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private void startOtaScriptSync() {
        Thread t = new Thread(() -> {
            try {
                // (a) Download release-channel manifest (ota/latest.json)
                byte[] manifestBytes = httpGetBytes(OTA_MANIFEST_URL, OTA_MANIFEST_MAX_BYTES);
                if (manifestBytes == null) return;

                OtaManifest manifest = parseOtaManifest(new String(manifestBytes, StandardCharsets.UTF_8));
                if (manifest == null) return;

                if (manifest.minAppVersionCode > 0) {
                    long appVer = getAppVersionCode();
                    if (appVer > 0 && appVer < manifest.minAppVersionCode) {
                        return;
                    }
                }

                // (b) Compare manifest version against currently loaded script version
                int[] currentVer = parseScriptVersion(loadBestScript());
                if (compareVersions(manifest.version, currentVer) <= 0) {
                    return;
                }

                // (c) Download script from the manifest url field
                byte[] scriptBytes = httpGetBytes(manifest.url, OTA_SCRIPT_MAX_BYTES);
                if (scriptBytes == null) return;

                // (d) Verify SHA-256 and script integrity; refuse to save/execute on mismatch
                if (!verifyOtaScript(scriptBytes, manifest, currentVer)) {
                    return;
                }

                File tmp = new File(getFilesDir(), OTA_FILE_NAME + ".tmp");
                try (FileOutputStream fos = new FileOutputStream(tmp)) {
                    fos.write(scriptBytes);
                }
                File dest = new File(getFilesDir(), OTA_FILE_NAME);
                // Atomic swap when supported on same dir
                if (!tmp.renameTo(dest)) {
                    try (FileOutputStream fos = new FileOutputStream(dest)) {
                        fos.write(scriptBytes);
                    }
                    tmp.delete();
                }
                // Immediately hot-upgrade the running page on the UI thread!
                runOnUiThread(() -> {
                    if (webView != null) {
                        injectIfSmartBase(webView.getUrl());
                    }
                });
            } catch (Exception ignored) {
            }
        });
        t.setDaemon(true);
        t.start();
    }

    @Override
    protected void onPause() {
        super.onPause();
        CookieManager.getInstance().flush();
    }

    private void closePopupWebView() {
        if (popupWebView != null) {
            root.removeView(popupWebView);
            popupWebView.destroy();
            popupWebView = null;
        }
    }

    @Override
    public void onBackPressed() {
        if (popupWebView != null) {
            if (popupWebView.canGoBack()) {
                popupWebView.goBack();
            } else {
                closePopupWebView();
            }
        } else if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }
}
