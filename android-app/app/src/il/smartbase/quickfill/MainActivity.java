package il.smartbase.quickfill;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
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
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

public class MainActivity extends Activity {

    private static final String START_URL = "https://smartbase.digital.idf.il/#/home/requests";
    private static final String SIMULATOR_URL = "file:///android_asset/simulator.html";
    private static final String OTA_SCRIPT_URL = "https://raw.githubusercontent.com/akunh1211/smartbase-quickfill/main/smartbase-quickfill.user.js";
    private static final String PREFS_NAME = "sb_quickfill_prefs";
    private static final String OTA_FILE_NAME = "quickfill_latest.js";
    private static final int REQ_TRIP_PERMS = 1001;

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
        root.addView(webView);
        setContentView(root);

        TripForegroundService.ensureNotificationChannels(this);
        if (!hasLocationPermission() || !hasNotificationPermission()) {
            requestTripPermissionsInternal();
        }

        configureWebView();
        startOtaScriptSync();
        handleIncomingIntent(getIntent());
        webView.loadUrl(START_URL);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIncomingIntent(intent);
    }

    private void handleIncomingIntent(Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        if (TripForegroundService.ACTION_QUICK_CLOSE.equals(action)) {
            int estOdo = intent.getIntExtra("estimatedOdo", 0);
            String tUrl = intent.getStringExtra("ticketUrl");
            hasPendingQuickClose = true;
            pendingQuickCloseOdo = estOdo;
            pendingQuickCloseUrl = tUrl != null ? tUrl : "";
            dispatchPendingQuickClose();
        } else if (intent.hasExtra("ticketUrl")) {
            String tUrl = intent.getStringExtra("ticketUrl");
            if (tUrl != null && !tUrl.isEmpty() && webView != null) {
                String cur = webView.getUrl();
                if (cur == null || !cur.equals(tUrl)) {
                    webView.loadUrl(tUrl);
                }
            }
        }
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
        return checkSelfPermission(android.Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
                || checkSelfPermission(android.Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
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
        }
        if (checkSelfPermission(android.Manifest.permission.ACCESS_COARSE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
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

    private int[] parseScriptVersion(String content) {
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

    private int compareVersions(int[] a, int[] b) {
        for (int i = 0; i < 3; i++) {
            if (a[i] != b[i]) return Integer.compare(a[i], b[i]);
        }
        return 0;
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

    private void startOtaScriptSync() {
        Thread t = new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                URL url = new URL(OTA_SCRIPT_URL + "?t=" + System.currentTimeMillis());
                conn = (HttpURLConnection) url.openConnection();
                conn.setUseCaches(false);
                conn.setRequestProperty("Cache-Control", "no-cache, no-store, must-revalidate");
                conn.setRequestProperty("Pragma", "no-cache");
                conn.setConnectTimeout(5000);
                conn.setReadTimeout(5000);
                conn.setRequestMethod("GET");
                if (conn.getResponseCode() == 200) {
                    String content = readAllUtf8(conn.getInputStream());
                    int[] remoteVer = parseScriptVersion(content);
                    int[] currentVer = parseScriptVersion(loadBestScript());
                    if (content.contains("__SMARTBASE_QUICKFILL_LOADED__") && compareVersions(remoteVer, currentVer) >= 0) {
                        File tmp = new File(getFilesDir(), OTA_FILE_NAME + ".tmp");
                        try (FileOutputStream fos = new FileOutputStream(tmp)) {
                            fos.write(content.getBytes(StandardCharsets.UTF_8));
                        }
                        File dest = new File(getFilesDir(), OTA_FILE_NAME);
                        // Atomic swap when supported on same dir
                        if (!tmp.renameTo(dest)) {
                            try (FileOutputStream fos = new FileOutputStream(dest)) {
                                fos.write(content.getBytes(StandardCharsets.UTF_8));
                            }
                            tmp.delete();
                        }
                        // Immediately hot-upgrade the running page on the UI thread!
                        runOnUiThread(() -> {
                            if (webView != null) {
                                injectIfSmartBase(webView.getUrl());
                            }
                        });
                    }
                }
            } catch (Exception ignored) {
            } finally {
                if (conn != null) conn.disconnect();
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
