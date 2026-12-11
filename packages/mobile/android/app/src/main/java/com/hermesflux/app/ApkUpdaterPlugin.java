package com.hermesflux.app;

import android.app.DownloadManager;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileInputStream;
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
        final String versionLabel = call.getString("version", "").trim();

        if (rawUrl == null || !rawUrl.startsWith("https://")) {
            call.reject("Only HTTPS APK URLs are allowed");
            return;
        }
        if (expectedSha256.length() != 64) {
            call.reject("Missing valid 64-char SHA-256 checksum");
            return;
        }

        final String sanitized = rawFileName.replaceAll("[^a-zA-Z0-9._-]", "_");
        final String safeFileName = sanitized.endsWith(".apk") ? sanitized : sanitized + ".apk";
        EXECUTOR.execute(() -> {
            final Context ctx = getContext();
            File targetFile = resolveTargetApkFile(ctx, safeFileName);
            boolean usedCache = false;
            try {
                if (targetFile.exists() && verifySha256(targetFile, expectedSha256)) {
                    usedCache = true;
                    emitProgress(100);
                } else {
                    DownloadManager dm = (DownloadManager) ctx.getSystemService(Context.DOWNLOAD_SERVICE);
                    if (dm != null) {
                        targetFile = downloadWithSystemManager(ctx, dm, rawUrl, safeFileName, versionLabel);
                    } else {
                        targetFile = downloadWithHttpFallback(ctx, rawUrl, safeFileName);
                    }

                    if (!verifySha256(targetFile, expectedSha256)) {
                        targetFile.delete();
                        call.reject("APK SHA-256 verification failed");
                        return;
                    }
                }

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !ctx.getPackageManager().canRequestPackageInstalls()) {
                    Intent permIntent = new Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + ctx.getPackageName())
                    );
                    permIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    ctx.startActivity(permIntent);
                    JSObject res = new JSObject();
                    res.put("status", "permission-required");
                    res.put("cached", usedCache);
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
                res.put("cached", usedCache);
                call.resolve(res);
            } catch (Exception err) {
                if (targetFile != null && targetFile.exists()) {
                    targetFile.delete();
                }
                call.reject(err.getMessage() != null ? err.getMessage() : "APK update error");
            }
        });
    }

    private static File resolveTargetApkFile(Context ctx, String safeFileName) {
        File downloadDir = ctx.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        if (downloadDir != null) {
            return new File(downloadDir, safeFileName);
        }
        return new File(new File(ctx.getCacheDir(), "updates"), safeFileName);
    }

    private File downloadWithSystemManager(
        Context ctx,
        DownloadManager dm,
        String rawUrl,
        String safeFileName,
        String versionLabel
    ) throws Exception {
        File downloadDir = ctx.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        if (downloadDir == null) {
            return downloadWithHttpFallback(ctx, rawUrl, safeFileName);
        }
        File targetFile = new File(downloadDir, safeFileName);
        if (targetFile.exists()) {
            targetFile.delete();
        }

        DownloadManager.Request req = new DownloadManager.Request(Uri.parse(rawUrl));
        req.setTitle(versionLabel.isEmpty() ? "Hermes Flux" : "Hermes Flux v" + versionLabel);
        req.setDescription(safeFileName);
        req.setMimeType("application/vnd.android.package-archive");
        req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
        req.setAllowedOverMetered(true);
        req.setAllowedOverRoaming(true);
        req.setDestinationInExternalFilesDir(ctx, Environment.DIRECTORY_DOWNLOADS, safeFileName);

        long downloadId = dm.enqueue(req);
        int lastPercent = -1;
        DownloadManager.Query query = new DownloadManager.Query().setFilterById(downloadId);

        while (true) {
            try (Cursor cursor = dm.query(query)) {
                if (cursor == null || !cursor.moveToFirst()) {
                    throw new IllegalStateException("System DownloadManager entry disappeared");
                }
                int statusIdx = cursor.getColumnIndex(DownloadManager.COLUMN_STATUS);
                int status = statusIdx >= 0 ? cursor.getInt(statusIdx) : DownloadManager.STATUS_FAILED;

                int downloadedIdx = cursor.getColumnIndex(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR);
                int totalIdx = cursor.getColumnIndex(DownloadManager.COLUMN_TOTAL_SIZE_BYTES);
                long downloaded = downloadedIdx >= 0 ? cursor.getLong(downloadedIdx) : 0L;
                long total = totalIdx >= 0 ? cursor.getLong(totalIdx) : 0L;
                if (total > 0) {
                    int pct = (int) Math.min(100, (downloaded * 100L) / total);
                    if (pct != lastPercent) {
                        lastPercent = pct;
                        emitProgress(pct);
                    }
                }

                if (status == DownloadManager.STATUS_SUCCESSFUL) {
                    emitProgress(100);
                    return targetFile;
                }
                if (status == DownloadManager.STATUS_FAILED) {
                    int reasonIdx = cursor.getColumnIndex(DownloadManager.COLUMN_REASON);
                    int reason = reasonIdx >= 0 ? cursor.getInt(reasonIdx) : -1;
                    throw new IllegalStateException("System DownloadManager failed (reason=" + reason + ")");
                }
            }
            Thread.sleep(250);
        }
    }

    private File downloadWithHttpFallback(Context ctx, String rawUrl, String safeFileName) throws Exception {
        File updatesDir = new File(ctx.getCacheDir(), "updates");
        if (!updatesDir.exists() && !updatesDir.mkdirs()) {
            throw new IllegalStateException("Unable to create cache updates directory");
        }
        File targetFile = new File(updatesDir, safeFileName);
        HttpURLConnection conn = null;
        try {
            URL url = new URL(rawUrl);
            conn = (HttpURLConnection) url.openConnection();
            conn.setInstanceFollowRedirects(true);
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(30000);
            int status = conn.getResponseCode();
            if (status < 200 || status >= 300) {
                throw new IllegalStateException("APK download failed with HTTP " + status);
            }

            long totalBytes = conn.getContentLengthLong();
            long downloaded = 0L;
            byte[] buffer = new byte[16384];
            try (
                InputStream in = new BufferedInputStream(conn.getInputStream());
                FileOutputStream out = new FileOutputStream(targetFile)
            ) {
                int read;
                int lastPercent = -1;
                while ((read = in.read(buffer)) != -1) {
                    out.write(buffer, 0, read);
                    downloaded += read;
                    if (totalBytes > 0) {
                        int pct = (int) Math.min(100, (downloaded * 100L) / totalBytes);
                        if (pct != lastPercent) {
                            lastPercent = pct;
                            emitProgress(pct);
                        }
                    }
                }
                out.flush();
            }
            return targetFile;
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
    }

    private void emitProgress(int pct) {
        JSObject progress = new JSObject();
        progress.put("percent", pct);
        notifyListeners("downloadProgress", progress);
    }

    private static boolean verifySha256(File file, String expectedSha256) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        byte[] buffer = new byte[16384];
        try (InputStream in = new BufferedInputStream(new FileInputStream(file))) {
            int read;
            while ((read = in.read(buffer)) != -1) {
                digest.update(buffer, 0, read);
            }
        }
        byte[] hashBytes = digest.digest();
        StringBuilder hex = new StringBuilder(64);
        for (byte b : hashBytes) {
            hex.append(String.format(Locale.ROOT, "%02x", b));
        }
        return hex.toString().equals(expectedSha256);
    }
}
