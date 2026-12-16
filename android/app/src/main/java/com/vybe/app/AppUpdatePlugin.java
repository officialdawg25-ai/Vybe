package com.vybe.app;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Locale;

/**
 * Installs a new VYBE app from the App Centre, the safe way. Nothing is ever installed silently: Android always shows its
 * own install screen and the person taps Install.
 *
 * download(): only from VYBE's own GitHub releases over HTTPS. The file goes to the app's private cache (a partly
 * downloaded file is resumed, not started again). Before it can be installed it must pass every check:
 *   1. its SHA-256 matches the release's published checksum;
 *   2. it is a VYBE app (package com.vybe.app) with a higher version code than this one;
 *   3. it is signed with exactly the same certificate as the app that is installed now.
 * Check 3 is what makes it trustworthy even if the published details were wrong: Android itself refuses an update signed
 * by anyone else, and we refuse it before even asking. An update installs over this app and keeps its data and sign-in.
 *
 * install(): checks the file again (it could have changed since), then opens Android's installer. If this phone has not
 * allowed VYBE to install apps yet, it opens that setting instead and says so.
 */
@CapacitorPlugin(name = "AppUpdate")
public class AppUpdatePlugin extends Plugin {
    private static final String ALLOWED = "https://github.com/officialdawg25-ai/Vybe/releases/download/";
    private static final long MAX_BYTES = 200L * 1024 * 1024;
    private volatile boolean cancelled;
    private volatile Thread worker;

    @PluginMethod
    public void info(PluginCall call) {
        try {
            Context c = getContext();
            PackageInfo me = own(c);
            JSObject r = new JSObject();
            r.put("packageName", c.getPackageName());
            r.put("versionName", me.versionName);
            r.put("versionCode", code(me));
            r.put("signer", hex(certs(me)));
            r.put("canInstall", Build.VERSION.SDK_INT < 26 || c.getPackageManager().canRequestPackageInstalls());
            r.put("sdk", Build.VERSION.SDK_INT);
            r.put("osVersion", Build.VERSION.RELEASE);
            call.resolve(r);
        } catch (Exception e) {
            call.reject("Couldn't read this app's details.", "info");
        }
    }

    @PluginMethod
    public void download(PluginCall call) {
        final String url = call.getString("url", "");
        final String sha = call.getString("sha256", "").toLowerCase(Locale.ROOT);
        final long versionCode = wholeNumber(call, "versionCode");
        if (!url.startsWith(ALLOWED) || url.contains("..") || !sha.matches("[0-9a-f]{64}") || versionCode <= 0) {
            call.reject("This download isn't from VYBE's releases.", "untrusted");
            return;
        }
        if (worker != null && worker.isAlive()) { call.reject("A download is already running.", "busy"); return; }
        cancelled = false;
        worker = new Thread(() -> run(call, url, sha, versionCode), "vybe-update");
        worker.start();
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        cancelled = true;
        call.resolve();
    }

    @PluginMethod
    public void install(PluginCall call) {
        final String sha = call.getString("sha256", "").toLowerCase(Locale.ROOT);
        final long versionCode = wholeNumber(call, "versionCode");
        Context c = getContext();
        File f = target(c, versionCode);
        try {
            if (!f.exists()) { call.reject("Download the update first.", "missing"); return; }
            String bad = verify(c, f, sha, versionCode);
            if (bad != null) { f.delete(); call.reject(bad, "verify"); return; }
            if (Build.VERSION.SDK_INT >= 26 && !c.getPackageManager().canRequestPackageInstalls()) {
                Intent s = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + c.getPackageName()));
                s.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                c.startActivity(s);
                JSObject r = new JSObject(); r.put("needsPermission", true); call.resolve(r);
                return;
            }
            Uri uri = FileProvider.getUriForFile(c, c.getPackageName() + ".fileprovider", f);
            Intent i = new Intent(Intent.ACTION_VIEW);
            i.setDataAndType(uri, "application/vnd.android.package-archive");
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            c.startActivity(i);
            JSObject r = new JSObject(); r.put("started", true); call.resolve(r);
        } catch (Exception e) {
            call.reject("Android couldn't open the installer.", "install");
        }
    }

    /**
     * A whole number sent from the app's screens. PluginCall.getLong only accepts a Long, but a small number such as a
     * version code arrives as an Integer, so getLong always gave 0 and every download was refused as untrusted.
     */
    static long wholeNumber(PluginCall call, String key) {
        Object v = call.getData().opt(key);
        if (v instanceof Integer || v instanceof Long) return ((Number) v).longValue();
        if (v instanceof Double && ((Double) v) == Math.rint((Double) v)) return ((Double) v).longValue();
        return 0L;
    }

    /* ------------------------------------------------------------------------------------------------ download */
    private void run(PluginCall call, String url, String sha, long versionCode) {
        Context c = getContext();
        File f = target(c, versionCode);
        File part = new File(f.getPath() + ".part");
        try {
            if (f.exists() && verify(c, f, sha, versionCode) == null) { done(call, f); return; }
            f.delete();
            //noinspection ResultOfMethodCallIgnored
            f.getParentFile().mkdirs();
            long have = part.exists() ? part.length() : 0;
            HttpURLConnection h = (HttpURLConnection) new URL(url).openConnection();
            h.setInstanceFollowRedirects(true);
            h.setConnectTimeout(15000);
            h.setReadTimeout(30000);
            if (have > 0) h.setRequestProperty("Range", "bytes=" + have + "-");
            int status = h.getResponseCode();
            if (!"https".equals(h.getURL().getProtocol())) throw new SecurityException("insecure");
            if (status == 416) { part.delete(); have = 0; h.disconnect(); h = (HttpURLConnection) new URL(url).openConnection(); status = h.getResponseCode(); }
            if (status != 200 && status != 206) throw new IllegalStateException("HTTP " + status);
            boolean resume = status == 206 && have > 0;
            if (!resume) have = 0;
            long len = h.getContentLengthLong();
            long total = len > 0 ? len + have : -1;
            if (total > MAX_BYTES) throw new IllegalStateException("too large");
            long got = have, lastSent = 0;
            try (InputStream in = h.getInputStream(); OutputStream out = new FileOutputStream(part, resume)) {
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = in.read(buf)) > 0) {
                    if (cancelled) throw new InterruptedException("cancelled");
                    out.write(buf, 0, n);
                    got += n;
                    if (got > MAX_BYTES) throw new IllegalStateException("too large");
                    if (got - lastSent > 256 * 1024) { lastSent = got; progress(got, total); }
                }
            } finally { h.disconnect(); }
            progress(got, total);
            if (!part.renameTo(f)) throw new IllegalStateException("rename");
            String bad = verify(c, f, sha, versionCode);
            if (bad != null) { f.delete(); call.reject(bad, "verify"); return; }
            done(call, f);
        } catch (InterruptedException e) {
            call.reject("Download stopped.", "cancelled");          // the part file stays, so a new download resumes
        } catch (SecurityException e) {
            part.delete();
            call.reject("The download wasn't secure, so it was stopped.", "insecure");
        } catch (Exception e) {
            call.reject("The download didn't finish. Check your connection and try again; it carries on where it stopped.", "network");
        } finally {
            worker = null;
        }
    }

    private void done(PluginCall call, File f) {
        JSObject r = new JSObject();
        r.put("verified", true);
        r.put("bytes", f.length());
        call.resolve(r);
    }

    private void progress(long got, long total) {
        JSObject p = new JSObject();
        p.put("received", got);
        p.put("total", total);
        notifyListeners("progress", p);
    }

    /** Null when the file is safe to install; otherwise what is wrong, in words. */
    private String verify(Context c, File f, String sha, long versionCode) throws Exception {
        if (!sha256(f).equals(sha)) return "The download didn't match VYBE's published checksum, so it was deleted.";
        PackageManager pm = c.getPackageManager();
        int flags = Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
        PackageInfo apk = pm.getPackageArchiveInfo(f.getPath(), flags);
        if (apk == null) return "The download isn't a complete app file, so it was deleted.";
        if (!c.getPackageName().equals(apk.packageName)) return "The download isn't the VYBE app, so it was deleted.";
        PackageInfo me = own(c);
        if (code(apk) != versionCode || code(apk) <= code(me)) return "The download isn't a newer VYBE app than this one.";
        byte[][] mine = certs(me), theirs = certs(apk);
        if (mine.length == 0 || mine.length != theirs.length) return "The download isn't signed by VYBE, so it was deleted.";
        for (int i = 0; i < mine.length; i++) if (!Arrays.equals(mine[i], theirs[i])) return "The download isn't signed by VYBE, so it was deleted.";
        return null;
    }

    /* ------------------------------------------------------------------------------------------------ helpers */
    private static File target(Context c, long versionCode) { return new File(new File(c.getCacheDir(), "updates"), "vybe-" + versionCode + ".apk"); }

    private static PackageInfo own(Context c) throws PackageManager.NameNotFoundException {
        int flags = Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
        return c.getPackageManager().getPackageInfo(c.getPackageName(), flags);
    }

    @SuppressWarnings("deprecation")
    private static long code(PackageInfo p) { return Build.VERSION.SDK_INT >= 28 ? p.getLongVersionCode() : p.versionCode; }

    /** The signing certificates' SHA-256 digests (the current signer only, as Android compares them). */
    @SuppressWarnings("deprecation")
    private static byte[][] certs(PackageInfo p) throws Exception {
        Signature[] s;
        if (Build.VERSION.SDK_INT >= 28) {
            if (p.signingInfo == null) return new byte[0][];
            s = p.signingInfo.hasMultipleSigners() ? p.signingInfo.getApkContentsSigners() : p.signingInfo.getSigningCertificateHistory();
            if (!p.signingInfo.hasMultipleSigners() && s != null && s.length > 1) s = new Signature[] { s[s.length - 1] };
        } else s = p.signatures;
        if (s == null) return new byte[0][];
        byte[][] out = new byte[s.length][];
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        for (int i = 0; i < s.length; i++) out[i] = md.digest(s[i].toByteArray());
        return out;
    }

    private static String hex(byte[][] certs) {
        if (certs.length == 0) return "";
        StringBuilder b = new StringBuilder();
        for (byte x : certs[0]) b.append(String.format(Locale.ROOT, "%02x", x));
        return b.toString();
    }

    private static String sha256(File f) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        try (InputStream in = new FileInputStream(f)) {
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) md.update(buf, 0, n);
        }
        StringBuilder b = new StringBuilder();
        for (byte x : md.digest()) b.append(String.format(Locale.ROOT, "%02x", x));
        return b.toString();
    }
}
