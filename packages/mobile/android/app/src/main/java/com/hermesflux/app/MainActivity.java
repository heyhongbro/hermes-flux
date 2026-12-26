package com.hermesflux.app;

import android.os.Build;
import android.provider.Settings;
import android.util.Log;
import android.webkit.WebSettings;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;
import java.io.IOException;
import java.net.URLEncoder;

public class MainActivity extends BridgeActivity {
    private static final String TAG = "HermesMainActivity";
    private GatewayWsProxyServer wsProxyServer;
    private int wsProxyPort;

    @Override
    protected void load() {
        registerPlugin(ApkUpdaterPlugin.class);
        try {
            wsProxyServer = new GatewayWsProxyServer();
            wsProxyPort = wsProxyServer.start();
        } catch (IOException err) {
            Log.e(TAG, "Failed to start local WebSocket Origin proxy", err);
        }

        // Inject HermesWsProxy/<port>/<nonce>, HermesDevice/<name>/<os>, and HermesLocales/<tags> into WebView UA
        final WebView preWebView = findViewById(com.getcapacitor.android.R.id.webview);
        if (preWebView != null) {
            if (wsProxyPort > 0 && wsProxyServer != null) {
                appendProxyUserAgent(preWebView, wsProxyPort, wsProxyServer.getAuthNonce());
            }
            appendDeviceMetaUserAgent(preWebView);
            appendSystemLocalesUserAgent(preWebView);
        }

        super.load();

        if (getBridge() != null && getBridge().getWebView() != null) {
            final WebView webView = getBridge().getWebView();
            if (wsProxyPort > 0 && wsProxyServer != null) {
                appendProxyUserAgent(webView, wsProxyPort, wsProxyServer.getAuthNonce());
            }
            appendDeviceMetaUserAgent(webView);
            appendSystemLocalesUserAgent(webView);
        }
    }

    @Override
    public void onConfigurationChanged(android.content.res.Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        if (getBridge() != null && getBridge().getWebView() != null) {
            appendSystemLocalesUserAgent(getBridge().getWebView());
        }
    }

    private String resolveNativeDeviceName() {
        String candidate = null;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N_MR1) {
            try {
                candidate = Settings.Global.getString(getContentResolver(), Settings.Global.DEVICE_NAME);
            } catch (RuntimeException err) {
                Log.w(TAG, "Failed to read Settings.Global.DEVICE_NAME", err);
            }
        }
        String normalized = candidate == null ? "" : candidate.replaceAll("[\\r\\n\\t/]+", " ").trim();
        if (normalized.isEmpty() || "unknown".equalsIgnoreCase(normalized) || "android".equalsIgnoreCase(normalized)) {
            final String manufacturer = Build.MANUFACTURER == null ? "" : Build.MANUFACTURER.trim();
            final String model = Build.MODEL == null ? "" : Build.MODEL.trim();
            if (!model.isEmpty()) {
                if (!manufacturer.isEmpty() && !model.toLowerCase().startsWith(manufacturer.toLowerCase())) {
                    final String capMfg = manufacturer.substring(0, 1).toUpperCase() + manufacturer.substring(1);
                    normalized = (capMfg + " " + model).trim();
                } else {
                    normalized = model;
                }
            } else if (!manufacturer.isEmpty()) {
                normalized = manufacturer.substring(0, 1).toUpperCase() + manufacturer.substring(1);
            } else {
                normalized = "Android";
            }
            normalized = normalized.replaceAll("[\\r\\n\\t/]+", " ").trim();
        }
        return normalized.length() > 48 ? normalized.substring(0, 48).trim() : normalized;
    }

    private static String encodeUaToken(String raw) {
        try {
            return URLEncoder.encode(raw, "UTF-8").replace("+", "%20");
        } catch (Exception err) {
            return raw.replaceAll("[^A-Za-z0-9._-]", "_");
        }
    }

    private void appendSystemLocalesUserAgent(WebView webView) {
        final String tags;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            tags = getResources().getConfiguration().getLocales().toLanguageTags();
        } else {
            tags = java.util.Locale.getDefault().toLanguageTag();
        }
        final String trimmed = tags == null ? "" : tags.trim();
        if (trimmed.isEmpty()) return;
        final WebSettings settings = webView.getSettings();
        final String current = settings.getUserAgentString();
        if (current == null) return;
        final String stripped = current.replaceAll("\\s*HermesLocales/[^\\s]+", "");
        settings.setUserAgentString(stripped + " HermesLocales/" + encodeUaToken(trimmed));
    }

    private void appendDeviceMetaUserAgent(WebView webView) {
        final WebSettings settings = webView.getSettings();
        final String current = settings.getUserAgentString();
        if (current != null && !current.contains("HermesDevice/")) {
            final String nameToken = encodeUaToken(resolveNativeDeviceName());
            final String releaseRaw = Build.VERSION.RELEASE == null ? "" : Build.VERSION.RELEASE.replaceAll("[\\r\\n\\t/]+", " ").trim();
            final String token = releaseRaw.isEmpty()
                ? ("HermesDevice/" + nameToken)
                : ("HermesDevice/" + nameToken + "/" + encodeUaToken(releaseRaw));
            settings.setUserAgentString(current + " " + token);
        }
    }

    private static void appendProxyUserAgent(WebView webView, int port, String authNonce) {
        final String token = (authNonce != null && !authNonce.isEmpty())
            ? ("HermesWsProxy/" + port + "/" + authNonce)
            : ("HermesWsProxy/" + port);
        final WebSettings settings = webView.getSettings();
        final String current = settings.getUserAgentString();
        if (current != null && !current.contains("HermesWsProxy/")) {
            settings.setUserAgentString(current + " " + token);
        }
    }

    @Override
    public void onDestroy() {
        if (wsProxyServer != null) {
            wsProxyServer.stop();
            wsProxyServer = null;
        }
        super.onDestroy();
    }
}
