# VYBE launch video: plan

**Format:** landscape 1920×1080, 30 fps, 20.0 s (600 frames). **Tone:** `default` leaning `app-store`: punchy, clean,
premium. **Music:** original 120 BPM track in A minor (Am F C G), so a beat is 0.5 s and a bar 2 s. Every cut lands on
a bar line.

## What it is (for a stranger, in one viewing)

VYBE is a social app for going out together: find plans and communities near you, get tickets, and share the night with
your people. Its own line: **"Life is better together."**

* **For** people in South African cities (Cape Town in the app's own copy) who want plans with friends rather than
  scrolling alone.
* **Apart** because one app covers discovering plans, buying tickets (PayFast and Ozow), communities, reels, memories,
  live stages and chats.
* **Visual hook:** the real app in a phone, flicking between screens, on VYBE purple.
* **Share caption:** "Plans, people, tickets and the night itself, in one app. VYBE: life is better together."

## Angle

The app answers the question everyone asks on a Friday: *where's everyone going?* The video asks it, then shows the app
answering it in three moves: find the plan, get in, share the moment.

## Storyboard (cuts on bar lines)

| # | Time | Scene | On screen | Sound |
|---|---|---|---|---|
| 1 | 0.0–2.0 | **Hook** | Dark VYBE purple. "Where's everyone going tonight?" builds word by word (fully settled by 1.1 s, held to 2.0 s). | Filtered pad and soft ticks; a whoosh builds into the drop |
| 2 | 2.0–4.0 | **Reveal** | The VYBE mark and wordmark land. "Life is better together." The phone rises with the real Home screen. | Drop: kick, bass, chords |
| 3 | 4.0–8.0 | **Find the plan** | Real Discover, category (Food & lifestyle) and plan screens in the phone. Caption: "Discover what moves you." Sub: "Plans, communities and people near you." | Groove, whoosh on the cut |
| 4 | 8.0–12.0 | **Get in** | Real ticket tiers (tap on VIP), then checkout with PayFast and Ozow (tap on Pay). Caption: "Get tickets in a few taps." Sub: "Pay on PayFast or Ozow's secure page." | Pluck melody enters |
| 5 | 12.0–16.0 | **Share the moment** | Three phones fan out: the memory sticker editor, a memory ("We graduated!") and an end-to-end encrypted chat. Caption: "Find your people, share the moment." Chips: Reels · Memories · Live · Encrypted chats. | Full groove |
| 6 | 16.0–20.0 | **Outro** | Wordmark, "Life is better together.", "Get the app" button, "Android · Web". | Sub hit on 18.0, ring-out |

The first five scenes come from the real app: the production build, driven by the browser checks' simulated backend,
captured at 3× pixel density. Every person, post, plan and message shown is a placeholder from those checks (Alice,
Bob, "Beach day", "Sunset session"). No real member data appears.

## Visual identity (from `src/styles.css` and `public/brand`)

* **Brand purple** `#6a4cff` (dark mode `#8c76ff`) and wordmark purple `#9366a9`. Dark surface `#0d0d12`.
* **Inter** variable typeface (the app's own font, from `@fontsource-variable/inter`), weights 650–800, tight tracking as
  in `.t-display`.
* **Logo:** the official `vybe-mark.svg`, and `vybe-wordmark-white.svg` on dark.

## Rules followed

* Readable: each caption is fully on screen for at least 0.3 s per word before anything leaves.
* No invented claims or numbers. Every line is the app's own copy or describes a screen that is shown.
* No secrets, internal hosts or real user data.
