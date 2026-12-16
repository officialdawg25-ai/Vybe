package com.vybe.app;

import android.Manifest;
import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.MediaRecorder;
import android.os.Build;
import android.os.SystemClock;
import android.util.Base64;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.File;
import java.io.RandomAccessFile;

/**
 * Voice notes recorded the way messaging apps do it: Android's own MediaRecorder on the phone's main microphone
 * (AudioSource.MIC, not the voice-call source), AAC at 48 kHz in an M4A file. The phone never enters call mode, so the
 * volume keys stay on media volume and the sound is full-band, not call quality. While recording, the app holds
 * exclusive audio focus: music in other apps pauses and resumes when the note is finished.
 */
@CapacitorPlugin(name = "VoiceNote", permissions = { @Permission(strings = { Manifest.permission.RECORD_AUDIO }, alias = "microphone") })
public class VoiceNotePlugin extends Plugin {
    private static final int CHUNK = 512 * 1024;
    private MediaRecorder recorder;
    private File file;
    private long startedAt, pausedAt, pausedTotal;
    private AudioFocusRequest focus;

    @PluginMethod
    public void start(PluginCall call) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) { requestPermissionForAlias("microphone", call, "afterPermission"); return; }
        begin(call);
    }

    @PermissionCallback
    private void afterPermission(PluginCall call) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) begin(call);
        else call.reject("Microphone access is blocked. Allow it in the phone's settings to record.", "denied");
    }

    private void begin(PluginCall call) {
        release(true);
        try {
            file = File.createTempFile("voice-", ".m4a", getContext().getCacheDir());
            MediaRecorder r = Build.VERSION.SDK_INT >= 31 ? new MediaRecorder(getContext()) : new MediaRecorder();
            r.setAudioSource(MediaRecorder.AudioSource.MIC);
            r.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4);
            r.setAudioEncoder(MediaRecorder.AudioEncoder.AAC);
            r.setAudioChannels(1);
            r.setAudioSamplingRate(48000);
            r.setAudioEncodingBitRate(call.getInt("bitrate", 128000));
            r.setOutputFile(file.getAbsolutePath());
            r.prepare();
            takeFocus();
            r.start();
            recorder = r;
            startedAt = SystemClock.elapsedRealtime(); pausedAt = 0; pausedTotal = 0;
            call.resolve();
        } catch (Exception e) {
            release(true);
            call.reject("Could not start recording on this phone.", "failed", e);
        }
    }

    @PluginMethod
    public void pause(PluginCall call) {
        if (recorder != null && pausedAt == 0) { try { recorder.pause(); pausedAt = SystemClock.elapsedRealtime(); } catch (Exception ignored) { } }
        call.resolve();
    }

    @PluginMethod
    public void resume(PluginCall call) {
        if (recorder != null && pausedAt != 0) { try { recorder.resume(); pausedTotal += SystemClock.elapsedRealtime() - pausedAt; pausedAt = 0; } catch (Exception ignored) { } }
        call.resolve();
    }

    /** Finishes the file and reports its length and size; the app then reads it in pieces with read(). */
    @PluginMethod
    public void stop(PluginCall call) {
        if (recorder == null || file == null) { call.reject("Nothing is being recorded.", "idle"); return; }
        long end = pausedAt != 0 ? pausedAt : SystemClock.elapsedRealtime();
        long ms = end - startedAt - pausedTotal;
        boolean ok = true;
        try { recorder.stop(); } catch (Exception e) { ok = false; }   // stop() throws when almost nothing was recorded
        try { recorder.release(); } catch (Exception ignored) { }
        recorder = null;
        dropFocus();
        if (!ok || file.length() == 0) { file.delete(); file = null; call.reject("Hold on a little longer to record.", "short"); return; }
        JSObject out = new JSObject();
        out.put("ms", ms); out.put("bytes", file.length()); out.put("mime", "audio/mp4");
        call.resolve(out);
    }

    /** A piece of the finished recording, as base64 (small pieces keep long notes within the bridge's limits). */
    @PluginMethod
    public void read(PluginCall call) {
        if (file == null) { call.reject("No recording.", "idle"); return; }
        long offset = Math.max(0L, AppUpdatePlugin.wholeNumber(call, "offset"));
        try (RandomAccessFile f = new RandomAccessFile(file, "r")) {
            long left = Math.max(0, f.length() - offset);
            byte[] buf = new byte[(int) Math.min(CHUNK, left)];
            f.seek(offset); f.readFully(buf);
            JSObject out = new JSObject();
            out.put("data", Base64.encodeToString(buf, Base64.NO_WRAP));
            out.put("done", offset + buf.length >= f.length());
            call.resolve(out);
        } catch (Exception e) { call.reject("Could not read the recording.", "read", e); }
    }

    /** Throws the recording away (after it has been read, or when the member cancels). */
    @PluginMethod
    public void discard(PluginCall call) { release(true); call.resolve(); }

    @Override
    protected void handleOnDestroy() { release(true); }

    private void release(boolean deleteFile) {
        if (recorder != null) {
            try { recorder.stop(); } catch (Exception ignored) { }
            try { recorder.release(); } catch (Exception ignored) { }
            recorder = null;
        }
        dropFocus();
        if (deleteFile && file != null) { file.delete(); file = null; }
    }

    private AudioManager audio() { return (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE); }

    private void takeFocus() {
        AudioManager am = audio(); if (am == null) return;
        if (Build.VERSION.SDK_INT >= 26) {
            focus = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
                .setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                .setOnAudioFocusChangeListener(c -> { })
                .build();
            am.requestAudioFocus(focus);
        } else {
            am.requestAudioFocus(null, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE);
        }
    }

    private void dropFocus() {
        AudioManager am = audio(); if (am == null) return;
        if (Build.VERSION.SDK_INT >= 26) { if (focus != null) { am.abandonAudioFocusRequest(focus); focus = null; } }
        else am.abandonAudioFocus(null);
    }
}
