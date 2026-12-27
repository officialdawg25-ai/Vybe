/**
 * What's new in VYBE: written from the merged pull requests (title, number and merge date as GitHub records them), newest
 * first. Add an entry with each release. `delivery` says how it reached phones: 'live' arrives by itself (the app shows
 * the live site; at most a restart), 'app' needed a new Android app, 'server' changed only the backend.
 */
export interface ReleaseNote {
  date: string                       // YYYY-MM-DD, the merge date
  title: string
  pr: number | null
  delivery: 'live' | 'app' | 'server'
  features?: string[]
  improvements?: string[]
  fixes?: string[]
  security?: string[]
}

export const RELEASE_NOTES: ReleaseNote[] = [
  {
    date: '2026-12-27', title: 'Engraved tickets and a new event plate', pr: null, delivery: 'live',
    improvements: [
      'Tickets are engraved like banknotes, each with its own pattern and the V seal, and catch the light as you touch them.',
      'A ticket’s name is printed once; organisers only name a ticket if they want something other than its tier.',
      'Date, place and online details unfold from one event plate.',
    ],
  },
  {
    date: '2026-12-25', title: 'Slimmer tickets, buy online tickets from the broadcast, and a tidier event page', pr: null, delivery: 'live',
    features: [
      'Buy an online ticket on the broadcast screen itself; if the show is on air you go straight in.',
    ],
    improvements: [
      'Tickets are now slim wristband-style passes.',
      'Planning together is one card with Decide, Jobs and Costs, and asks people to start things only when you run a plan others are on.',
      'When, where and online fold into one toggle on the event page, and the price line follows your ticket types.',
      'Directions, Apple Maps and Share sit side by side.',
    ],
    security: [
      'Paid ticket sales now need saved organiser details and a venue booking for each event, checked by VYBE.',
    ],
  },
  {
    date: '2026-12-25', title: 'Venue tickets and online tickets, kept separate', pr: null, delivery: 'live',
    improvements: [
      'Every ticket now does one thing: a venue ticket gets you in at the door, and an online ticket plays the event’s broadcast on VYBE. There are no more “Venue + online” tickets, so one ticket can’t be used at the door and online at the same time.',
      'Organisers who sell both add a venue ticket and an online ticket as two ticket types. New ticket types start as venue tickets.',
      'Events with a broadcast say above their tickets what each kind is for.',
      'Tickets already sold as “Venue + online” keep what they were bought with.',
    ],
    security: [
      'VYBE’s servers refuse any ticket that tries to be both. An online ticket is still refused at every door, and a venue ticket never plays the broadcast.',
    ],
  },
  {
    date: '2026-12-25', title: 'Easier plan creation', pr: null, delivery: 'live',
    features: ['Online events can be streamed on VYBE, with no outside link: set up the broadcast and copy its details into OBS or Larix.'],
    improvements: ['Choose a time zone from a searchable list.', 'Review your plan at a glance, or as a list.', 'Loading now shows the VYBE V in the middle of the screen.'],
  },
  {
    date: '2026-12-25', title: 'Tickets that look like the real thing', pr: null, delivery: 'live',
    features: [
      'Each tier is now printed on its own stock: Early bird on ivory paper, General on VYBE violet card, VIP in black with gold foil, VVIP in obsidian with a holographic strip, Backstage in brushed aluminium, and Student on white card.',
      'Hybrid tickets are printed with a Hybrid tag and “Venue + online”, so you can see at a glance that a ticket gets you in at the door or lets you watch the broadcast. Online-only tickets say “Watch online only” and carry an online pass line.',
    ],
    improvements: [
      'Tickets have a real perforated stub, a foil-stamped tier name, an “Admit one” line and printed perk marks.',
      'Organisers choose a finish (Classic, Foil shine, Security print or Plain) and an optional accent for the stripe. The stock always stays the tier’s own.',
      'The New ticket type form is grouped into The ticket, What it includes, Price and quantity, and Look, with the live preview pinned at the top while you scroll. What it includes is now three clear choices instead of a dropdown.',
      'Lighter on phones: ticket styles load only on screens that show tickets, with no images or 3D.',
    ],
  },
  {
    date: '2026-12-25', title: 'Broadcast spending limits', pr: null, delivery: 'live',
    features: ['Organisers see a cost estimate and the free viewing left this month before and during a broadcast.'],
    improvements: ['Free viewing, including replays, has monthly limits with alerts. Paid ticket holders are never limited.'],
  },
  {
    date: '2026-12-25', title: 'A clearer place list', pr: null, delivery: 'live',
    improvements: ['Choosing a place now shows easy-to-read rows in your theme’s text colour, and says so when street and village search is unavailable.'],
  },
  {
    date: '2026-12-25', title: 'Trusted circle, explained', pr: null, delivery: 'live',
    improvements: [
      'The Trusted circle page now opens by saying what it’s for: share where you are with a few chosen friends at a busy event, and meet up without a string of “where are you?” messages.',
      'Three short steps show how it works: invite, share when you choose, stop at any time. With nobody in your circle yet, it leads straight to inviting your first friend.',
      'Friends has fewer buttons in its header: the search there now appears only on Discover and opens people search. Circle and Connections keep their own search and lists.',
    ],
  },
  {
    date: '2026-12-25', title: 'Sturdier maps', pr: null, delivery: 'live',
    improvements: [
      'Plans at the same spot share one pin with a count.',
      'Meeting points stay readable when the signal drops.',
      'If Google Maps refuses to load, VYBE shows its own plan of the area.',
      'Admins can test whether Google is actually answering.',
    ],
  },
  {
    date: '2026-12-25', title: 'Event broadcasts and hybrid tickets: watch an event online with your ticket', pr: 123, delivery: 'live',
    features: [
      'Organisers can broadcast their event from OBS, vMix, Wirecast, a phone (Larix) or a production desk such as an ATEM, over RTMPS or SRT, from the new Broadcast tab and control room.',
      'Tickets now say what they include: Venue + broadcast, Venue only, or Watch online only. Online-only tickets are refused at the door, and venue-only tickets don’t unlock the broadcast.',
      'A separate broadcast screen plays the event in adaptive quality, waits for the stream to start, reconnects by itself, and offers a replay for up to 30 days when the organiser records it.',
      'Ticket holders get one notification when the broadcast goes live. Each ticket plays on one device at a time.',
      'Organisers see who’s watching now, the most at once and minutes watched, can make a new stream key, and can restream to YouTube, Facebook or any RTMP server.',
    ],
    improvements: [
      'Broadcasting has no setup or monthly fee. The usual ticket commission applies, plus a R5 delivery charge on each paid online-only ticket, taken from the organiser’s share. Buyers pay the ticket price only.',
      'Free broadcasts, open to anyone on VYBE, can have up to 100 free viewers at once. Ticket holders are never limited.',
      'Organisers agree to the new Event Broadcast Terms before setting up a broadcast, and buyers see them at checkout for tickets that include one.',
    ],
    security: [
      'Every viewer’s ticket is checked on VYBE’s servers before playback, and each playback link is personal and expires within 45 minutes.',
      'Stream keys are never stored by VYBE: they’re shown only to the event’s organisers, and a new key can be made at any time.',
    ],
  },
  {
    date: '2026-12-25', title: 'Search any place when choosing where to explore', pr: null, delivery: 'live',
    improvements: ['The town box suggests suburbs, streets and venues as you type, when Google Maps is switched on. The city list is still there.'],
  },
  {
    date: '2026-12-25', title: 'Find my circle: a trusted circle, meeting points and temporary location sharing at events', pr: null, delivery: 'app',
    features: [
      'Trusted circle: invite friends you trust with where you are. They have to accept, and being friends isn’t enough on its own.',
      'Find my circle on event pages: see which of your trusted circle are going too, and what they’ve said (on my way, here, left, meet me at…).',
      'Share my location with people you choose from your trusted circle: once, or live while VYBE is open, for up to 8 hours. A bar at the top shows it’s on, with Stop.',
      'Organisers can add meeting points (Main stage, VIP area, Food court, Entrance, Parking…) with directions and an optional pin.',
    ],
    improvements: [
      'Every shared location says how old it is, and an old one is marked as possibly out of date.',
      'Place search and travel times cost VYBE less: one Google search session per search and cheaper route requests, with a daily limit admins can change.',
    ],
    security: [
      'Locations are never shared by default, never with organisers, and never with anyone blocked. Stopping wipes the location at once; ended shares are deleted within a week.',
      'The Android app now asks for location only while it is open, when you tap to use it. It never tracks you in the background. Update the app to use location on Android.',
    ],
  },
  {
    date: '2026-12-25', title: 'Profile likes, a day in your life, a better booking page and consent at every checkout', pr: null, delivery: 'live',
    features: [
      'Like a profile with the heart, and see how many likes it has.',
      'Lifestyle: show your morning, day, evening and night with a few short videos and pictures.',
      'World and Work are now tabs, and Common ground shows you both, with mutual friends, plans together and “Invite to a plan”.',
      'Choose the kinds of collaboration you’re open to. Asking to collaborate starts with a message ready to send.',
      'Booking is four clear steps, with places suggested as you type.',
      'Every purchase asks you to agree to what applies to it, with the full text a tap away.',
    ],
    improvements: [
      'Suggestion rails move by themselves and stop while you touch them.',
      'Music releases sit on sideways rails. Connection requests are more compact.',
    ],
    fixes: [
      'Follower and following counts now match the lists, including pages you follow.',
      'Deleting a ripple updates the original post’s count.',
      'Replying to a moment in a video now sends on the first tap.',
      'Bookings is back in the account menu.',
    ],
  },
  {
    date: '2026-12-25', title: 'Share to your chats, groups, communities and pages; Finance shows what you sold, VYBE’s fee and what’s yours', pr: null, delivery: 'live',
    features: [
      'Share on a post, photo, video or reel now opens VYBE’s share sheet: send it into any chat or group (or to a friend you haven’t chatted with yet), post it to your feed, a community you’re in or a page you run, copy the link, or use another app.',
      'Sending to a chat puts the link in that chat’s message box, so you can add a note; it is sent the way the chat sends everything, end-to-end encrypted where the chat is.',
      'VYBE admins see what VYBE kept from each product (tickets, bookings, stage passes, plans, shop) for any period, next to what went to sellers.',
    ],
    improvements: [
      'Finance shows what buyers paid for what you sold, VYBE’s fee, your share and how much of it you can be paid now, step by step. Each event lists tickets sold, the amount sold, VYBE’s fee with its rate, and your share.',
    ],
    fixes: [
      'Finance labelled your share “Total sales”, so it looked as if VYBE had taken no fee. VYBE’s fee was always taken when each order was made; the screen now shows the amount sold and the fee separately.',
      'Saving bank details when secure storage isn’t switched on now says so plainly, and that nothing was saved.',
    ],
  },
  {
    date: '2026-12-23', title: 'A fairer free recap plan, ten-year time capsules, and alerts when a stream takes off', pr: null, delivery: 'server',
    features: [
      'Time capsules can be sealed for up to ten years, and you are told when one opens.',
      'When your live stream takes off (more people watching, more hearts), friends and followers who aren’t watching get one alert, in two waves at most, following their live alert settings. You see a note when it goes out.',
    ],
    improvements: [
      'The free recap plan: 2 open recaps, each with up to 100 photos and videos and 25 people. Recaps made before keep the room they had.',
    ],
  },
  {
    date: '2026-12-23', title: 'A Work tab you can be booked from, experiences you want to look through, Discover that stays put', pr: null, delivery: 'live',
    features: [
      'Work is now a real portfolio: your work leads with its pictures and videos (tap to see it large, filter by discipline), next to proof from VYBE’s records: bookings delivered, credits a page confirmed, checks by VYBE.',
      'Visitors can book you straight from Work (with your lowest real price), book a specific service, start a conversation about a collab or commission, or share your portfolio.',
      '“Worked with” lists your credits by year, says which ones the page confirmed, and which are still only added by you.',
      'Your own Work tab shows a short checklist of what makes your work easier to trust, with a link to each step.',
    ],
    improvements: [
      'Experiences on a profile are now picture cards: the latest one large, the rest grouped by month, with the towns as a filter and a line of facts (plans, towns, recaps, from when to when).',
      'Discover remembers what it showed: opening it again, or opening the app again, shows the same rails at once and refreshes them quietly, instead of loading from scratch. Pictures appear only once fully loaded, never in strips.',
      'Short messages (like “Location permission is blocked”) are one calm, wide bar instead of a cramped bubble.',
      'App information shows just your version and the last check. The technical details are behind “Copy details for support”, for when support asks.',
    ],
    fixes: ['The rings around people in the followers and following tray are no longer cut off at the top.'],
  },
  {
    date: '2026-12-23', title: 'Recaps and time capsules on profiles, clearer plans, a better way to go live', pr: null, delivery: 'live',
    features: [
      'Profiles now show Recaps: the ones someone made and the ones they’re in. Visitors only see recaps they could open anyway.',
      'Time capsules on your profile: sealed ones count down to the day they open (only you see them), opened ones are there for everyone you share them with. “Seal one” starts a capsule a year out, with quick picks.',
      'Schedule a stream as free, for a plan’s ticket holders, or with paid passes on VYBE STAGE, all from the same sheet, with quick times like “Tomorrow 19:00”. When it’s done: share the link, add it to your calendar, or open its sales.',
    ],
    improvements: [
      'Go live has title ideas, a clear Everyone / Friends only choice that says who gets notified, and one-tap ways to schedule for later or sell passes instead.',
      'Studio plans are full-width cards you read top to bottom, nothing squeezed or cut off. Each one shows what it adds over your plan, and a full plan tells you how to free a space.',
      'Inside a recap, its creator sees how full it is (photos and videos, people) and where to get more room.',
    ],
  },
  {
    date: '2026-12-23', title: 'A new kind of profile', pr: null, delivery: 'live',
    improvements: [
      'Vibe signature: what someone is into now glows along a line drawn from their own interests, unique to them. Interests you share are lit up and marked “you too”.',
      'Follow and Add friend sit together in one capsule, with chat and share beside it. Nothing overlaps on any phone, however narrow.',
      'Tap Followers or Following and the actual people appear right there, so you can go straight to their profiles. “Followed by …” opens them too.',
      'The World tab opens on Common ground: what the two of you share, only you, and only them, with mutual friends and a Plan something button. Interests are no longer listed twice.',
    ],
  },
  {
    date: '2026-12-22', title: 'Billboards and Discover show their pictures at once', pr: null, delivery: 'live',
    improvements: [
      'No more grey “play” screen while a video loads: billboards, Discover tiles and every other video show their own picture or colour instead.',
      'A video’s first frame is kept on your phone once it has played, so next time the billboard or tile shows it immediately, and the clip plays from your phone.',
      'The billboard opens on what it showed last time and refreshes in the background, so there is no loading box when you open VYBE, sign in or switch screens.',
      'Home and Discover share their billboards: while you are on one, the other is quietly got ready, so switching screens shows it straight away.',
    ],
  },
  {
    date: '2026-12-22', title: 'The notifications reminder no longer squeezes the billboard', pr: null, delivery: 'live',
    improvements: [
      'The “turn on notifications” reminder is now a small card floating above the bottom bar, like the update reminder, so the billboard and your feed stay where they are.',
      'It only appears on Home, never over Reels, chats or Live, and × still puts it away for three days.',
    ],
  },
  {
    date: '2026-12-20', title: 'A calmer update reminder and a tidier App Centre', pr: null, delivery: 'live',
    improvements: [
      'The new-app reminder is now a small card (“New VYBE app · Update”). Later keeps it away for three days instead of returning every time VYBE opens, and it doesn’t show on the App Centre itself.',
      'The App Centre is grouped like Settings: your update status first, then this app’s versions, the three newest updates (with See all), and About and Help as simple rows.',
      'The App Centre explains what to do if Google Play Protect stops an update: your current app keeps working.',
    ],
  },
  {
    date: '2026-12-20', title: 'A clearer Settings screen, and the VYBE V on notifications', pr: null, delivery: 'app',
    improvements: [
      'Settings is now one list grouped like other social apps: your account, how you use VYBE, display and media, creator and organiser tools, and help. Each row shows its current setting, and a search box finds any setting by name.',
      'Each part of Settings opens on its own screen with a Back arrow, and the phone’s Back button returns to the list.',
      'Notification choices are grouped (friends, posts and comments, plans and events, communities) with All on and All off.',
      'If your account has a restriction, Settings says so at the top and opens Account status.',
      'Notifications on Android show the official VYBE V in VYBE purple (new app version).',
    ],
  },
  {
    date: '2026-12-16', title: 'Notifications in your notification panel, even with VYBE open', pr: null, delivery: 'app',
    improvements: [
      'With the new Android app, a push lands in your notification panel even while VYBE is open (before, it reached the app but not the panel).',
      'VYBE notifications have their own channel (“VYBE notifications”) set to pop up, and show the VYBE mark in the status bar.',
    ],
  },
  {
    date: '2026-12-16', title: 'Push notifications reach your phone', pr: null, delivery: 'live',
    fixes: [
      'Push notifications never worked in the Android app: a fault in how the app talked to the phone made push look unsupported, so the switch and the “Get notified” card never appeared and no phone was ever signed up. Fixed.',
    ],
    improvements: [
      'If your phone already allows VYBE’s notifications, push turns on by itself (switch it off in Settings any time). Otherwise VYBE asks, and “Not now” asks again after a few days instead of never.',
      'Settings → Notifications: “Send a test notification” sends a real push to your phone and tells you exactly what happened. If signing up your phone fails, Settings shows the reason.',
      'A notification that arrives while VYBE is open now shows on screen.',
    ],
  },
  {
    date: '2026-12-15', title: 'App updates download again', pr: null, delivery: 'app',
    fixes: [
      'The App Centre’s Download button refused every new app with “This download isn’t from VYBE’s releases”. Apps with that fault now download the new app in the browser instead; from this app on, updates install from the App Centre again.',
      'Voice notes longer than about 30 seconds recorded in the Android app now save properly. Older apps show a clear message instead of getting stuck.',
    ],
  },
  {
    date: '2026-12-15', title: 'Shuffled feed with new posts first, pictures that stay put, the organiser console', pr: null, delivery: 'live',
    features: [
      'Home: new posts you haven’t seen always come first; everything after them is shuffled, leaning on friends, recent posts and the creators you enjoy, never the same person twice in a row.',
      'Organiser console on your own event: tickets sold, ticket sales, RSVPs and check-ins at a glance, a 14-day sales chart, a launch checklist with the next best step, and every tool grouped into Tickets, Door, Promote, Audience and Settings.',
    ],
    improvements: [
      'Profile pictures, covers, logos and Discover artwork are kept on the phone: they show at once on every screen and visit, even on a weak connection.',
      'Discover’s category videos play from the phone after the first visit.',
      'No grey scroll bar line at the edge while scrolling (on Android, fully with the newer app).',
      'Your own profile picture shows at once in the header, and Discover’s category cards keep their pictures between visits.',
    ],
    fixes: ['Buttons on the event page sit side by side instead of overlapping or wrapping unevenly.'],
  },
  {
    date: '2026-12-12', title: 'VYBE App Centre and memory replies', pr: null, delivery: 'app',
    features: [
      'App Centre: checks for updates for real and says what it found, or that it couldn’t check.',
      'A new Android app can be downloaded and installed from inside the app, checked against VYBE’s checksum and signing key.',
      'Report a problem or ask for help from the App Centre, with app details only if you agree.',
      'Memories: reply with words, a voice note or a video note from the new Reply button; hold the heart for every reaction.',
    ],
    security: ['Voice and video replies to a memory can be opened only by the person who sent them and the memory’s owner.'],
  },
  {
    date: '2026-12-12', title: 'Story screen, one-box comment composer, landing page in Arial', pr: 103, delivery: 'live',
    improvements: ['Memories show who posted, the caption and the counts over the bottom of the picture.', 'The comment composer is one box with photo, voice, video and @ buttons.'],
  },
  {
    date: '2026-12-12', title: 'Conversations round 3: viewer controls, Moments, mentions, answers, pictures', pr: 102, delivery: 'app',
    features: ['@mentions, answers marked by the author, pictures in comments and live updates.', 'Full-screen video with its conversation beside it.'],
    improvements: ['Feed videos play with sound (needs the newer Android app).', 'Voice and video notes pause the video and resume it afterwards.'],
  },
  { date: '2026-12-11', title: 'Replies to a comment can be saved', pr: 101, delivery: 'server', fixes: ['Replying to a comment no longer failed with an error.'] },
  { date: '2026-12-11', title: 'Conversation highlights with VYBE Intelligence', pr: 100, delivery: 'live', features: ['Highlights of long conversations.'], fixes: ['Saving the conversation kind and editing comments.'] },
  { date: '2026-12-11', title: 'Conversation Space', pr: 99, delivery: 'live', features: ['Comments open as a near full-screen layer with context, ordering and invitations.'] },
  { date: '2026-12-11', title: 'Reels offline', pr: 98, delivery: 'live', features: ['Reels watched on Wi-Fi are kept on the phone and play with no connection.'] },
  {
    date: '2026-12-11', title: 'Media: faster delivery and an outage fix', pr: null, delivery: 'server',
    fixes: ['Photos and videos failed to load for a while; the media edge was fixed.'], improvements: ['Stored videos moved to VYBE’s own storage.'],
  },
  { date: '2026-12-10', title: 'Posts send by themselves after a dropped connection', pr: 96, delivery: 'live', improvements: ['A post that couldn’t send finishes when the connection is back.'] },
  { date: '2026-12-10', title: 'Media served from the app’s own address', pr: 91, delivery: 'live', improvements: ['Pictures and videos load faster through an edge cache.'] },
  { date: '2026-12-10', title: 'Performance: network tiers and adaptive video', pr: 89, delivery: 'live', improvements: ['Videos start at a quality that suits the connection.'] },
  { date: '2026-12-10', title: 'Android: keyboard suggestions and swipe typing work again', pr: 88, delivery: 'app', fixes: ['Word suggestions, autocorrect and swipe typing in every field.'] },
]
