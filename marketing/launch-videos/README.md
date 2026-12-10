# VYBE launch videos

Each video is 20 s at 30 fps with an original soundtrack, normalised to about -14 LUFS. Each poster `.jpg` is also baked
in as the video's frame 0, so platforms show it as the thumbnail. Captions ready to post are in `share-copy.txt`.

| Tone | Landscape 1920×1080 | Vertical 1080×1920 (Reels, TikTok, Shorts) |
|---|---|---|
| Default (playful, clean) | `default/vybe-launch.mp4` | none |
| Polished (elegant, 96 BPM) | `polished/vybe-launch-polished.mp4` | `polished/vybe-launch-polished-vertical.mp4` |
| Cinematic (trailer) | `cinematic/vybe-launch-cinematic.mp4` | `cinematic/vybe-launch-cinematic-vertical.mp4` |
| Chaotic (fast, loud, 150 BPM) | `chaotic/vybe-launch-chaotic.mp4` | `chaotic/vybe-launch-chaotic-vertical.mp4` |

Storyboards: `default/plan.md` and `plan-tones.md`.

Every screen is the real VYBE app, captured from the production build running against the browser checks' simulated
backend. All people, plans, messages and numbers shown are placeholders, not member data.

## Re-rendering

The videos need Node with Playwright, Chromium, ffmpeg, and Python 3 with numpy.

* **Tones:** run `cd source/tones && bash build.sh <polished|cinematic|chaotic> <landscape|vertical> <posterSeconds>`.
  The script writes to the parent folder, so move or rename the output afterwards. Generate the music first with
  `python3 music2.py <tone> music-<tone>.wav`.
* **Default:** `source/default/index.html` loads screens from `shots3x/`. Point it at `../tones/shots/`, which holds the
  same captures. Then run `node render.mjs frames all` and encode the frames with `music.py`.

`render.mjs` uses the Chromium at `/opt/pw-browsers/chromium-1243/chrome-linux64/chrome`. Change `executablePath` to
render on another machine.
