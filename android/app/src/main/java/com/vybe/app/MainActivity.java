package com.vybe.app;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(VoiceNotePlugin.class);   // voice notes on the phone's own recorder (see VoiceNotePlugin)
        super.onCreate(savedInstanceState);
    }
}
