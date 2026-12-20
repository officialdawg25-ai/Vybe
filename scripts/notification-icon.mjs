// Makes the Android notification icon (android/app/src/main/res/drawable/ic_stat_vybe.xml) from the official standalone
// V in src/brand/logoPaths.ts, so the status bar and notifications show the same V as the app. Run after the logo changes:
//   node scripts/notification-icon.mjs
import { readFileSync, writeFileSync } from 'node:fs'

const src = readFileSync(new URL('../src/brand/logoPaths.ts', import.meta.url), 'utf8').replace(/^[\s\S]*?export const WORDMARK = /, '')
const W = JSON.parse(src.slice(0, src.lastIndexOf('}') + 1))
const V = W.letters.find(l => l.id === 'V'), H = W.height
// A square canvas with the V centred and a margin (Android's 24dp small icons keep about 2dp clear on each side).
const side = Math.max(V.w, H) * 1.18, tx = (side - V.w) / 2, ty = (side - H) / 2
const xml = `<?xml version="1.0" encoding="utf-8"?>
<!-- The official standalone VYBE V (src/brand/logoPaths.ts, made by scripts/notification-icon.mjs). Android draws the
     status bar and notification icon in one colour, so it is white on transparent; push_accent tints it. -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="${side.toFixed(1)}"
    android:viewportHeight="${side.toFixed(1)}">
    <group android:translateX="${tx.toFixed(1)}" android:translateY="${ty.toFixed(1)}">
        <path
            android:fillColor="#FFFFFFFF"
            android:fillType="evenOdd"
            android:pathData="${V.d}" />
    </group>
</vector>
`
writeFileSync(new URL('../android/app/src/main/res/drawable/ic_stat_vybe.xml', import.meta.url), xml)
console.log(`ic_stat_vybe.xml: the V (${V.w} × ${H}) on a ${side.toFixed(1)} square`)
