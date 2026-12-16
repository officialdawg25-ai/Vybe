package com.vybe.app;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.os.Build;
import android.os.Bundle;
import android.webkit.WebView;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(VoiceNotePlugin.class);   // voice notes on the phone's own recorder (see VoiceNotePlugin)
        registerPlugin(AppUpdatePlugin.class);   // App Centre: verified download and install of a new app (see AppUpdatePlugin)
        super.onCreate(savedInstanceState);
        pushChannel();
        // Feed videos play with sound from the start, like other video apps, instead of waiting for a first tap.
        // Members can still turn feed sound off in Settings; the website keeps the browser's usual rule.
        WebView web = getBridge() != null ? getBridge().getWebView() : null;
        if (web != null) {
            web.getSettings().setMediaPlaybackRequiresUserGesture(false);
            // No scroll bar line at the screen edge while scrolling (the page hides its own too).
            web.setVerticalScrollBarEnabled(false);
            web.setHorizontalScrollBarEnabled(false);
        }
    }

    /**
     * VYBE's own notification channel, with high importance so a push shows as a banner and in the notification panel
     * (Firebase's fallback channel is "Miscellaneous" at default importance, which some phones keep quiet). Making it
     * again is harmless: Android keeps the member's own choices for an existing channel.
     */
    private void pushChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm == null) return;
        NotificationChannel ch = new NotificationChannel(getString(R.string.push_channel_id), getString(R.string.push_channel_name), NotificationManager.IMPORTANCE_HIGH);
        ch.setDescription(getString(R.string.push_channel_description));
        ch.enableVibration(true);
        ch.setShowBadge(true);
        nm.createNotificationChannel(ch);
    }
}
