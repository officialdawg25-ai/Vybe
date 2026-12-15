package com.vybe.app;

import android.os.Bundle;
import android.webkit.WebView;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(VoiceNotePlugin.class);   // voice notes on the phone's own recorder (see VoiceNotePlugin)
        registerPlugin(AppUpdatePlugin.class);   // App Centre: verified download and install of a new app (see AppUpdatePlugin)
        super.onCreate(savedInstanceState);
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
}
