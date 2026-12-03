package com.hermesflux.app;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(name = "ApkUpdater")
public class ApkUpdaterPlugin extends Plugin {
    private static final ExecutorService EXECUTOR = Executors.newSingleThreadExecutor();

    @PluginMethod
    public void downloadAndInstall(PluginCall call) {
        final String rawUrl = call.getString("url", "");
        final String expectedSha256 = call.getString("sha256", "").trim().toLowerCase(Locale.ROOT);
        final String rawFileName = call.getString("fileName", "hermes-flux-update.apk");

        if (rawUrl == null || !rawUrl.startsWith("https://")) {
            call.reject("Only HTTPS APK URLs are allowed");
            return;
        }
        if (expectedSha256.length() != 64) {
            call.reject("Missing valid 64-char SHA-256 checksum");
            return;
        }

        final String safeFileName = rawFileName.replaceAll("[^a-zA-Z0-9._-]", "_");
        EXECUTOR.execute(() -> {
            HttpURLConnection conn = null;
            File updatesDir = new File(getContext().getCacheDir(), "updates");
            if (!updatesDir.exists() && !updatesDir.mkdirs()) {
                call.reject("Unable to create cache updates directory");
                return;
            }
            File targetFile = new File(updatesDir, safeFileName.endsWith(".apk") ? safeFileName : safeFileName + ".apk");

            try {
                URL url = new URL(rawUrl);
                conn = (HttpURLConnection) url.openConnection();
                conn.setInstanceFollowRedirects(true);
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(30000);
                int status = conn.getResponseCode();
                if (status < 200 || status >= 300) {
                    call.reject("APK download failed with HTTP " + status);
                    return;
                }

                long totalBytes = conn.getContentLengthLong();
                long downloaded = 0L;
                MessageDigest digest = MessageDigest.getInstance("SHA-256");
                byte[] buffer = new byte[16384];

                try (
                    InputStream in = new BufferedInputStream(conn.getInputStream());
                    FileOutputStream out = new FileOutputStream(targetFile)
                ) {
                    int read;
                    int lastPercent = -1;
                    while ((read = in.read(buffer)) != -1) {
                        out.write(buffer, 0, read);
                        digest.update(buffer, 0, read);
                        downloaded += read;
                        if (totalBytes > 0) {
                            int pct = (int) Math.min(100, (downloaded * 100L) / totalBytes);
                            if (pct != lastPercent) {
                                lastPercent = pct;
                                JSObject progress = new JSObject();
                                progress.put("percent", pct);
                                notifyListeners("downloadProgress", progress);
                            }
                        }
                    }
                    out.flush();
                }

                byte[] hashBytes = digest.digest();
                StringBuilder hex = new StringBuilder(64);
                for (byte b : hashBytes) {
                    hex.append(String.format(Locale.ROOT, "%02x", b));
                }
                if (!hex.toString().equals(expectedSha256)) {
                    targetFile.delete();
                    call.reject("APK SHA-256 verification failed");
                    return;
                }

                final Context ctx = getContext();
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !ctx.getPackageManager().canRequestPackageInstalls()) {
                    Intent permIntent = new Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + ctx.getPackageName())
                    );
                    permIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    ctx.startActivity(permIntent);
                    JSObject res = new JSObject();
                    res.put("status", "permission-required");
                    call.resolve(res);
                    return;
                }

                Uri apkUri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", targetFile);
                Intent installIntent = new Intent(Intent.ACTION_VIEW);
                installIntent.setDataAndType(apkUri, "application/vnd.android.package-archive");
                installIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(installIntent);

                JSObject res = new JSObject();
                res.put("status", "installer-launched");
                call.resolve(res);
            } catch (Exception err) {
                if (targetFile.exists()) {
                    targetFile.delete();
                }
                call.reject(err.getMessage() != null ? err.getMessage() : "APK update error");
            } finally {
                if (conn != null) {
                    conn.disconnect();
                }
            }
        });
    }
}
