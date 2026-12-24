# ChitChat 2.0

Realtime chat for teams and friends: direct and group conversations, replies, threads, reactions, voice messages, file sharing, pinned messages, read receipts and search. Messages and files are end-to-end encrypted: the server stores and relays only ciphertext.

Version 2.0 is a rebuild of the 2023 assessment project. The client, server, data model and realtime layer were all rewritten. Existing users and messages can be migrated (see [Migrating from 2023](#migrating-from-the-2023-version)).

## Features

| Area | What you get |
| --- | --- |
| Messaging | Realtime delivery, optimistic sending with retry, edit (↑ edits your last message), delete for everyone |
| Replies and threads | WhatsApp-style quoted replies (click to jump) and Slack-style threads in a side panel |
| Selecting messages | Click or tap a message (or hold it) to select it: reply, save, copy, delete, edit or pin from the bar over the header, or react right there. Pick several to copy or delete them together. Quicker still: pull a message to the right on touch screens, or double-click beside it with a mouse, to reply |
| Reactions | Quick reactions plus a full emoji picker, synced live |
| Read receipts | Sending, sent, delivered and seen, per message, in groups too |
| Presence | Online dots, "last seen", animated typing indicator |
| Voice messages | Record in the browser, waveform playback, 1×/1.5×/2× speed |
| Files | Images (grid and lightbox), PDFs, docs, audio, video, with upload progress, paste and drag-and-drop |
| Pinned messages | Pin bar in the header that cycles through pins; list in the info panel |
| End-to-end encryption | Messages, photos, files and voice notes are encrypted in the browser, without any setup or wording in the app ([details](#end-to-end-encryption)) |
| Search | Conversation list and people search; search inside a chat (runs in the browser, on decrypted messages) with highlighted matches |
| Groups | Create, rename, describe, set a photo; admins add/remove members and promote/demote; system messages for changes |
| Chat actions | Hover a chat (or tap ⋮ on touch screens) to pin, mute or delete it. **Delete for me** hides a direct chat and its history for you only, and it comes back, empty, if they write again; in a group it means leaving. **Delete for everyone** removes the chat, messages, keys and files for every member (either person in a direct chat; admins only in a group) |
| Organizations and privacy | Sign up on your own (the default), ask to join an organization with its invite code, or create one. Its owner approves everyone who asks. A public account in an organization switches between **Public** and the organization with one tap; each side has its own chats, groups and contacts. An account made for an organization lives only there. Public accounts can be private ([details](#who-can-reach-whom)) |
| Saved | A private, encrypted place for files, photos, videos, audio, links and notes. Choose Save on any message, use the bookmark in shared media, or drag things in from a chat or your computer. Drag them back onto a chat, or choose Send to chat. Items can have your own note, a collection and a pin, and link back to the original message |
| Notepad | A page beside any chat where you type, draw or dictate. Private until you turn on **Show to…**; then it appears in the other person's chat window and follows you live. Let people edit, and you write on it together. Send it to the chat as a picture or text, or save a copy to Saved |
| Moments | Share a photo, a video or a few words on a colour for 24 hours. A video can be any length or size: drag the handles on the strip of its frames to choose the part to post (up to 60 seconds), and turn its sound off if you like; the part is cut, and made smaller when it's over 25 MB (720p), on your own device before it's sent (the browser's video encoder through [Mediabunny](https://mediabunny.dev); a browser without one can still cut, without making it smaller). **Moments** in the sidebar (the bottom bar on phones) lists everyone's moments, newest first, with a badge for the people with something new. Tap the sides to go back and forward, hold to pause, swipe down to close or sideways to the next person. Comment on someone's moment, send a heart or a quick emoji, or message them; comments go to the owner alone. Owners see who viewed and what they said, and can delete a moment early. A photo, a video or words can have music: a song from the library (Apple's catalogue through the iTunes Search API: top songs, or search any song or artist), of whose 30-second preview you choose the 15 seconds that play, credited with a link to it on Apple Music; or a song of your own. In the Android app that's a searchable list of the songs on the phone (after it asks to read your music); on the web, a file you choose. Of your own song too you choose the 15 seconds. On a video the music plays instead of the video's own sound, as long as the video's part (a 30-second preview plays over again when the video is longer). The moment then stays on screen for the music's length, and viewers can pause or mute it. After a day a moment disappears from every screen and is deleted from the database along with its file and comments. Encrypted end to end like messages |
| Voice and video calls | One-to-one calls from a chat's header or details, the Calls list, or **Call back** on a call in the chat. Sound and picture go straight between the two devices (WebRTC), encrypted end to end; a relay helps where networks don't let them meet ([details](#calls)). Ringing on every device of the person called, and on their phone through a push while the app is closed; answering on one stops the others. Mute, camera on and off, front or back camera, speaker (Android), minimise to a bar and keep chatting. The other side sees when you're muted or your camera is off; a weak connection is shown and the camera asks for less until it's better. A dropped connection mends itself, and a call carries on when the server connection blinks. Each call leaves one line in the chat ("Video call (2:31)", "Missed voice call") and in Calls, which lists them newest first; remove one or clear the list for yourself |
| Phone and email | Add a phone number (with its country code) and change your email in your profile. In Settings, Privacy, choose who sees each: **Everyone**, **Nobody** (the default) or **Selected** people. Those who may see them find them in the chat's details, as call and email links |
| Info panel | Profile or group info, shared Media / Files / Links / Voice with counts, members, mute, pin, clear history |
| Chat list | Shows a chat once someone has written in it, from either side; opening a contact and leaving without writing adds nothing. Groups appear as soon as they're made. The app opens on Chats after every sign-in. The ⋮ menu at the top holds New group, New moment, Mark all as read, your organization, the theme and Settings (on phones Settings is reached only from there, not from the bottom bar) |
| Notifications | A bell at the top of Chats collects what happens outside your chats: join requests (let people in or decline right there), being let in, declined or removed, becoming an organization's owner, being added to or removed from a group, made its admin, a group or chat deleted, and requests to edit your notepad (allow right there). The server keeps them for three months, so nothing is missed while you're away; the badge clears on every device once you've looked. New messages stay in the chat list, with in-app toasts, optional sound and desktop notifications, and per-chat mute |
| Appearance | Light, dark or system theme; responsive from phone to ultrawide |

## Architecture

```
Browser (React 19 + Vite)                    Server (Node 22+, Express 5)                MongoDB
┌──────────────────────────────┐  REST /api  ┌──────────────────────────────┐            ┌──────────────┐
│ zustand stores               │────────────▶│ routes → zod validation      │───────────▶│ users        │
│  auth · chat · ui · toast    │  httpOnly   │ controllers → chat.service   │            │ conversations│
│ components                   │  cookie     │ uploads (multer, allow-list) │            │ chat_messages│
│                              │             │                              │            │ uploads.*    │
│ socket.io-client             │◀───────────▶│ Socket.IO (cookie or ticket) │            └──────────────┘
└──────────────────────────────┘  websocket  └──────────────────────────────┘
```

- **Messages are written over REST, and the server broadcasts them over Socket.IO.** Sockets only carry small signals: typing, read, presence. Every write is validated and authorised in one place.
- **Sessions live in an httpOnly, SameSite=Lax cookie.** JavaScript can't read the token, and cross-site requests don't carry it. The socket handshake uses the same cookie.
- **Read receipts are high-water marks.** Each member of a conversation has `lastDeliveredAt` and `lastReadAt`, so marking a chat read is one write, not one per message. A message's status is derived from those marks.
- **Notepads are [Yjs](https://github.com/yjs/yjs) documents.** Each change is encrypted in the browser, stored as the next numbered entry (`pad_updates`), and passed on to everyone who has the page open. Changes made at the same time, or offline, combine without conflicts. Every 100 changes, a client replaces them with one merged entry. Carets and half-drawn strokes travel over the socket and are never stored. The server decides who may read and write.
- **The API is always same-origin for the browser.** In development, Vite proxies `/api` and `/uploads`. On Vercel, rewrites forward them to Render. When everything runs on one server, it serves `client/dist` itself. The session cookie therefore always belongs to the site you're on.
- **The socket gets a two-minute ticket.** The client calls `GET /api/auth/socket-token`, which returns a ticket and, when the API lives on another host, its address. The browser connects there directly, because WebSockets can't go through Vercel's proxy. Tickets only open sockets, and the REST API rejects them.
- **Calls are set up over the socket and then leave it.** The server checks who may call whom, rings the other person's devices and phone, passes the two devices' connection offers to each other and keeps the log. Sound and picture then go between the devices ([details](#calls)).
- **Uploads are stored in MongoDB (GridFS), not on disk.** Free hosts like Render wipe the disk on every restart, and the database already holds everything else. Files are streamed in and out, with byte ranges for seeking in audio and video.

### Project structure

```
Chat-application/
├── client/                     React app (Vite)
│   ├── vercel.json             Vercel build, rewrites to Render, security headers
│   ├── public/                 logo, topo.svg (generated contour pattern), theme.js
│   ├── scripts/gen-topo.mjs    regenerates the contour background
│   └── src/
│       ├── components/
│       │   ├── chat/           Conversation, MessageList, MessageBubble, Composer, Attachments, Reactions
│       │   ├── panel/          InfoPanel, ThreadPanel
│       │   ├── pad/            Notepad: PadPanel (list), PadEditor, PadSheet (text + ink), PadShare
│       │   ├── moments/        MomentsDock (button + tray beside the Chats title), MomentsPanel (the Android app's Moments screen), MomentRing, MomentViewer, MomentComposer, MusicPicker (music and the part that plays)
│       │   ├── call/           CallScreen (ringing, the call, minimised bar)
│       │   ├── sidebar/        ChatList, ContactsPanel, CallsPanel, Settings/Profile, PrivacySection, PeoplePicker
│       │   └── common/         Avatar, Modal, Popover/Menu, Toasts, Lightbox, EmojiPicker (lazy)
│       ├── hooks/              useRealtime (socket → stores), useVoiceRecorder, useMediaQuery
│       ├── lib/                api, socket, rtc (a call's connection), ringtone, call-device (what the phone adds), formatting, media, receipts, previews, platform (the Android build flag)
│       ├── pages/              AuthPage, ChatApp
│       ├── store/              auth, chat, call, ui, toast (zustand)
│       └── styles/             tokens, base, app, chat, panel, auth
├── render.yaml                 Render Blueprint for the server
└── server/
    ├── src/
    │   ├── config/             env (validated), db
    │   ├── models/             User, Conversation, Message
    │   ├── middleware/         auth, validate (zod), upload, error
    │   ├── controllers/        auth, user, conversation, message, upload
    │   ├── services/           chat.service (create/broadcast), serialize (DTOs)
    │   ├── socket/             Socket.IO: auth, rooms, presence, typing, read; calls.js (ringing and call setup)
    │   ├── routes/             all REST routes in one file
    │   ├── app.js / server.js
    ├── scripts/                seed.js (demo data), migrate-legacy.js, import-disk-uploads.js
    └── test/api.test.js        end-to-end API + realtime tests
```

## Getting started

Requirements: **Node.js 22.9+** and **MongoDB 6+** (local, Docker, or Atlas).

```bash
npm run install:all

cp server/.env.example server/.env
# edit server/.env: set MONGO_URL and a long random JWT_SECRET:
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"

npm run db            # local MongoDB on :27017, data in .mongo-data/ (skip if you use Atlas)
npm run seed          # optional demo workspace — log in as demo / password123
npm run dev:server    # API on http://localhost:5000
npm run dev:client    # app on http://localhost:5173  (second terminal)
```

To point the Vite proxy at a different API, set `VITE_API_TARGET=http://host:port` when starting the client.

### Production on one server

```bash
npm start   # builds client/dist, then the server serves app + API on PORT
```

Run it behind HTTPS (`NODE_ENV=production` makes the cookie `Secure`).

## Deploying: Vercel (client) + Render (server)

```
browser ──▶ your-app.vercel.app ── static React app
              ├─ /api/*, /uploads/*  ── rewrite ──▶ chitchat-api-tgzi.onrender.com ──▶ MongoDB Atlas
browser ──────────── websocket (ticket) ───────────▶ chitchat-api-tgzi.onrender.com
```

1. **Database.** Create a free MongoDB Atlas cluster. Under *Network Access*, allow `0.0.0.0/0`, because Render's free plan has no fixed IP. Copy the connection string, including a database name, for example `…mongodb.net/chitchat?retryWrites=true&w=majority`.
2. **Render.** Choose *New → Blueprint* and pick this repository. [`render.yaml`](render.yaml) creates the `chitchat-api` service and generates `JWT_SECRET`. When asked, enter:
   - `MONGO_URL`: the Atlas string.
   - `CLIENT_ORIGIN`: your Vercel address. You can fill this in after step 3.
   Once it's live, open `https://<service>.onrender.com/api/health`. It should return `{"ok":true}`.
3. **Vercel.** Choose *Add New → Project*, import this repository and set **Root Directory** to `client`. [`client/vercel.json`](client/vercel.json) sets up the build, the rewrites to Render and the security headers. If Render gave your service a different address than `chitchat-api-tgzi.onrender.com`, change it in `client/vercel.json`. It appears three times: in two rewrites and in the `connect-src` policy.
4. **Demo data.** On its first start, Render loads the demo workspace (log in as `demo` / `password123`), but only while the database has no users. To start without demo data, change Render's start command to `npm start`. To replace existing demo data (for example, the unencrypted demo from before end-to-end encryption), drop the database's collections in Atlas, then restart the Render service.

Things to know about the free plans:
- Render sleeps after 15 minutes without traffic. The first visit after that takes about a minute, and the app shows a "Starting the server" note meanwhile.
- Atlas's free cluster holds 512 MB, and uploads count towards it. `MAX_UPLOAD_MB` defaults to 25.
- Moving from the old disk storage: `npm --prefix server run import:uploads` copies `server/uploads/*` into the database.

## Deploying: Hostinger (client and server on two subdomains)

Example: the client on `https://chat.example.com` and the API on `https://chatapi.example.com`. Both must be subdomains of the same domain, or browsers won't send the session cookie.

1. **Server.** Create a Node.js app from the `server` folder (entry file `src/server.js`, Node 22.9 or newer) and set these environment variables in hPanel. `.env` is not in the repository, so the app stops at startup without them, which shows up as a 503:
   - `NODE_ENV=production`
   - `MONGO_URL`: the Atlas string, including the database name. Atlas's *Network Access* must allow the server's IP.
   - `JWT_SECRET`: a long random string.
   - `CLIENT_ORIGIN=https://chat.example.com`
   - `FIREBASE_SERVICE_ACCOUNT` (optional): turns on push notifications for the Android app. See [Push notifications](#push-notifications-android-app).
   - `CLOUDFLARE_TURN_KEY_ID` and `CLOUDFLARE_TURN_API_TOKEN`, or `TURN_URLS` with `TURN_USERNAME` and `TURN_CREDENTIAL` or `TURN_SECRET`: a relay for calls between networks that can't reach each other directly. Without one, calls on mobile data often ring but stay on "Connecting…". See [Calls](#calls).
   - `MUSIC_COUNTRY` (optional, default `IN`): the Apple store whose songs and top chart the music library on moments shows. The library (Apple's iTunes Search API) needs no key.
   Then open `https://chatapi.example.com/api/health`. It should return `{"ok":true}`.
2. **Client.** Build with `VITE_API_TARGET=https://chatapi.example.com`, either in `client/.env` or as a build variable in hPanel, and publish `client/dist`, including the hidden `.htaccess` file. The address is fixed at build time, so rebuild after changing it.

Hostinger's web and cloud plans don't accept WebSockets. Realtime falls back to HTTP long-polling, which needs no setup.

### Push notifications (Android app)

The Android app gets new messages and notifications through Firebase Cloud Messaging while it's closed or in the background. Every registered phone is pushed; while ChitChat is on screen, the app shows its own banner instead.

From app version 1.5.0 a push wakes the app's own service even when the app is closed. The service shows the notification and sends back the signed receipt the push carries (`POST /api/push/delivered`), so the sender sees the message as delivered (two ticks) as soon as the phone has it, as in other chat apps. Muted chats and thread replies send a silent push that only confirms delivery. Older app versions get pushes that Android shows directly; their messages count as delivered when the app next connects.

1. In the [Firebase console](https://console.firebase.google.com), open the project that holds the Android app (package `com.prooptivise.chitchat`).
2. Go to *Project settings*, then *Service accounts*, and select *Generate new private key*. A JSON file downloads.
3. Set it as `FIREBASE_SERVICE_ACCOUNT` on the server, in any of these forms:
   - the file's contents on one line
   - base64 of the file: `base64 -w0 key.json`. This is the easiest to paste into a hosting panel.
   - the path to the file on the server
4. Restart the server, then open `https://<your API>/api/health`. It shows `"push":{"on":true,"project":"…"}` when push works, or `"on":false` with the reason. At startup the server makes a trial send (nothing is delivered) to check the key with Google.

If push is on but a phone gets nothing while the app is closed:

- The phone needs app version 1.4.8 or newer, *Phone notifications* on in Settings, and notifications allowed for ChitChat in Android's settings.
- Many phones (Xiaomi, Redmi, POCO, Oppo, Vivo, Realme, OnePlus, Samsung with battery saving) block notifications for apps closed from the recent-apps list until they're allowed to run in the background. In Android Settings, Apps, ChitChat: turn on *Autostart* if it's there, and set *Battery* to *No restrictions* (or *Unrestricted*). WhatsApp and Instagram usually have this already.
- A phone without Google Play services can't get push notifications.

The key lets anyone send notifications as your app: keep it out of git and out of the client. Without it everything else works, and the app notifies only while it's running, as before.

### Tests

```bash
npm test                                         # uses mongodb://127.0.0.1:27017
TEST_MONGO_URL=mongodb://host:port npm test      # or another MongoDB
```

The suite boots the real app on a random port with a throwaway database. It covers auth, permissions, calls (ringing every device, answering on one, offers reaching only that device, busy, missed, declined from a phone's notification, coming back after a dropped connection, the call list), phone and email privacy, realtime delivery, receipts, typing, replies, reactions, edits, pins, threads, saved items, notepads, moments (including the deletion a day later), notifications, push notifications, pagination, uploads and group admin rules. It also checks the encryption: the database holds only ciphertext, plaintext and stale keys are refused, keys rotate when members change, and every signature verifies.

## Migrating from the 2023 version

The new messages live in `chat_messages`; your old `messages` collection is not modified. Users are kept as they are: old passwords still work, and old multiavatar images still display.

```bash
npm --prefix server run migrate:legacy
```

The migration groups old messages into one direct conversation per pair of users and keeps the original timestamps. It is safe to run more than once. Once you've checked the result, you can drop the old `messages` collection.

## Who can reach whom

ChitChat has a public side and organizations. Every chat and group belongs to one side.

| Account | Sides | Finds and messages |
| --- | --- | --- |
| Public (default) | Public | Everyone public, except private accounts |
| Public, private | Public | Only people who already have a direct chat with it. It can still start chats itself |
| Public, in an organization | Public and the organization | On each side, its people. The app switches between them with one tap at the top of Chats, Groups and Contacts |
| Made for an organization (signed up with its code, or created it) | The organization | Only its people |

- **Joining is a request.** With the invite code, people ask to join; the organization's owner sees the requests in their profile (and a notification) and lets each person in or declines. Someone who signed up with a code sees no one, and no one sees them, until they're let in. They can withdraw and use ChitChat as a public account instead.
- **The owner** sees the code, can replace it (people already in stay) and can remove people. If the owner leaves, the longest-standing account takes over.
- **Two people can have two chats**, one on each side, when both are public accounts in the same organization.
- **Leaving an organization**, or being removed, also means leaving its groups. Its chats become read-only. An account made for the organization becomes a public one.
- **Accounts from before** this model that were in an organization are moved to "made for it", and their chats with each other inside it, when the server starts. Nothing is deleted.
- The server enforces all of this in `server/src/services/access.js`; the clients only hide what wouldn't work.

## Calls

One-to-one voice and video calls, in the web app and the Android app.

**How a call is made.** The caller's app asks the server over the socket (`call:invite`). The server checks that the two have a one-to-one chat they can still write in and that neither is on another call, rings every open device of the other person (`call:incoming`), and pushes their phone. The first device to answer gets the call; the others stop ringing. The two devices then exchange connection offers (SDP and ICE candidates) through the server, which passes them on to that one device and stores nothing of them. From then on sound and picture go directly between the devices with WebRTC, encrypted end to end by WebRTC itself (DTLS-SRTP). The server writes a log (who, when, how it ended, how long) and one line in the chat. Calls ring for 45 seconds. If a device loses the server during a call, the call goes on and the device picks it up again when it reconnects; after 30 seconds away the call ends.

**Finding a way between the devices.** Each device first learns its public address from a STUN server (Google's free ones by default, `STUN_URLS` to change). That's enough on most Wi-Fi and home connections. Some networks, often mobile data and strict office networks, don't let two devices reach each other directly; then the call needs a **TURN relay**, which passes the call's encrypted packets along without being able to read them. Without one, those calls ring and are answered, then stay on "Connecting…" and end with "Couldn't connect". To add one:

- **Cloudflare (recommended: 1,000 GB a month free).** In the Cloudflare dashboard open *Realtime*, then *TURN Server*, and create a TURN key. It shows a **Turn Token ID** and an **API Token** (shown once: copy it then). Set on the server `CLOUDFLARE_TURN_KEY_ID=<Turn Token ID>` and `CLOUDFLARE_TURN_API_TOKEN=<API Token>`. The server asks Cloudflare for relay passwords that last a day and hands them to calls; the API token itself never leaves the server. If Cloudflare can't be reached, calls go on without a relay and the server log says why.
- **Metered.** Sign up at [metered.ca](https://www.metered.ca/stun-turn), open *TURN Server* in the dashboard, and create a credential. Set on the server:
  `TURN_URLS=turn:global.relay.metered.ca:80,turn:global.relay.metered.ca:443,turns:global.relay.metered.ca:443?transport=tcp`, `TURN_USERNAME=…`, `TURN_CREDENTIAL=…` (the values from the dashboard; use the server names it shows if they differ). Check its current free allowance on their pricing page.
- **Your own [coturn](https://github.com/coturn/coturn)** on a VPS with a public IP. In `turnserver.conf` set `use-auth-secret`, `static-auth-secret=<a long random string>`, `realm=<your domain>`, and a certificate for `turns:`. Open UDP and TCP 3478, TCP 5349 and the relay port range (49152–65535 UDP by default). Then set `TURN_URLS=turn:turn.example.com:3478,turns:turn.example.com:5349` and `TURN_SECRET=<the same string>`. Each person then gets a password that works for six hours.

Restart the server after changing these. To check: open `https://<your API>/api/health`; `calls.relay` says `cloudflare`, `turn`, or `none` (no relay set), and `calls.check` whether the relay itself takes the username and password: `ok`, `refused` (check `TURN_USERNAME` and `TURN_CREDENTIAL`), `unreachable` (check the address and port in `TURN_URLS`) or `error`. Quotes and spaces around the values, as some hosting panels keep them, are ignored; an entry in `TURN_URLS` that isn't a `stun:`, `turn:` or `turns:` address is left out, with a line in the log.

**When a call doesn't connect.** The device that gives up (after 30 seconds on "Connecting…", or when someone hangs up while it's still connecting) tells the server which kinds of network address each side found, and the server logs a line such as `[calls] … never connected (caller): own addresses host,srflx; the other side's host,srflx; relay offered: no`. `srflx` is an address found through STUN, `relay` one through TURN; no `relay` on either side means no relay was set or it refused the password.

**On Android** a call rings full screen with the phone's ringtone, also while ChitChat is closed, with Answer and Decline; Decline works without opening the app. During a call a notification with Hang up keeps it going in the background, a voice call uses the earpiece and turns the screen off at the ear, and the speaker can be switched. Android 14 and later ask once before an app may ring over the lock screen: Settings, Calls, **Ring over the lock screen**, Allow. Without it, calls show as a heads-up notification that still rings.

**Not yet:** group calls, switching a voice call to video, and calls from the browser while the tab is closed (the web app rings while it's open; the Android app rings any time).

## End-to-end encryption

Everything is built on the browser's WebCrypto API, with no extra crypto libraries. The same module, `e2ee-core.js`, runs in the browser and in Node (the seed script and tests use it). There are two identical copies, one per deploy root, and a test fails if they drift apart.

**Your password never leaves the browser.** It goes through PBKDF2-SHA256 (600,000 iterations) with a per-user salt, and then HKDF splits the result into two keys:

- an *auth secret*, which is sent instead of the password and bcrypt-hashed by the server, and
- a *vault key*, which stays in the browser and encrypts your private keys. The encrypted bundle (the "key vault") is stored on the server so you can sign in on another device.

**Each user has two key pairs.** X25519 is used for key agreement and Ed25519 for signatures. On each device the private keys are kept in IndexedDB as non-extractable `CryptoKey`s. If they're missing, for example on a new browser or after site data was cleared, the app asks for your password to unlock them.

**Each conversation has its own key.**

- It's a random AES-256-GCM key. A copy is wrapped for each member: an ephemeral X25519 exchange, then HKDF, then AES-GCM.
- The member who creates the key signs every wrapped copy with Ed25519, so the server can't hand out a key of its own.
- When members join or leave, the next sender rotates to a new key (a new "epoch"). Removed members can't read anything sent afterwards.
- New members start with an empty history. They never receive the keys to older messages.

**Each message** is encrypted with AES-256-GCM. The conversation, sender and epoch are bound in as associated data, so the server can't move a message to another chat or change who it's from. Each message is also signed by its sender. The encrypted payload holds the text and the private part of every attachment: its file name, type, dimensions, waveform, and the file's own key. Each file is encrypted with its own key before upload, and the server stores it as `application/octet-stream`.

**Checking who you're talking to.** The app remembers each contact's key the first time it sees it ("trust on first use") and warns you if that key ever changes.

### What the server can still see

End-to-end encryption hides what you say, not that you said something. The server can still see:

- who is in which conversation and when messages are sent
- message, file and attachment sizes, and whether an attachment is an image, file, voice note or video
- reactions, read receipts, pins and edit/delete events
- whether a message contains a link (this powers the Links tab)
- profiles: names, usernames, avatars and status (these aren't encrypted)
- saved items: their type, file size, dates and whether they're pinned (titles, notes, collections and sources are encrypted)
- notepads: which chat they belong to, who owns, sees and edits them, when, and roughly how much changed (titles, text and drawings are encrypted)
- moments: who shared one, on which side, who may see it and who has, who commented and when, when it ends, and the files' sizes (the words, caption, colour, comments, the photo or video, the part of someone's own song and which library track plays are encrypted)
- calls: who called whom, when, voice or video, how it ended and how long it lasted. Not what was said or shown: sound and picture don't pass through the server
- phone numbers and emails, and who each person lets see theirs (these aren't encrypted; the server shows them only to the people allowed)
- notifications: who did what to whom (asked to join, added to a group…) with organization and group names, which are already visible to it

Push notifications to the Android app pass through Google's Firebase. They carry the sender's name, the group's name and the kind of message ("New message", "Photo", "Voice message"), never what it says.

### Trade-offs to know about

- **A forgotten password means lost messages.** No one, including the server, can reset it. Changing your password while signed in is fine: it re-encrypts your key vault with the new password and keeps the same keys.
- **Saved copies outlive the chat.** If a chat or message is deleted for everyone, files and text someone put in Saved stay with them. A file is removed from storage once no message or saved item uses it.
- **Dictation may leave the browser.** "Speak" in a notepad uses the browser's own speech recognition. Where that isn't available on the device, the browser sends the audio to its maker (Google for Chrome). ChitChat asks before the first use.
- **Comments are private by the server's rule.** A comment is encrypted with the moment's key, which everyone who can see the moment holds; the server gives each comment only to the moment's owner.
- **Library music is played from Apple.** Which song a moment plays is encrypted, but each viewer's app fetches its 30-second preview from Apple (through a redirect from the server, so a moment can only name a song, not an address). Apple sees that a viewer's device played that preview, as it does for any listener. Apple offers these previews to promote the songs: a moment always credits the song and links to it on Apple Music. Using previews as a soundtrack is not what Apple's terms are written for; a licensed music service would be needed for a commercial launch. Music from someone's own song is uploaded encrypted like a photo, and only the 15 seconds they chose leave their device.
- **A direct call shows your network address to the other person.** To connect directly, the two devices learn each other's IP addresses, as in most calling apps. A TURN relay, when used, also sees both addresses, never the call's content.
- **A seen moment can be kept.** Like any photo shown on a screen, someone can screenshot it or save the decrypted file during its day. Deleting a moment removes it from the server and from screens that are open, not from copies already made.
- **Access to a notepad is enforced by the server.** Someone who could once see a notepad keeps its key, so taking access back relies on the server no longer sending them the page.
- **Search runs in your browser.** It decrypts the last 2,000 messages of the chat. The server-side search endpoint was removed.
- **You trust the code the website serves.** This is true of every web-based E2EE app. Someone who controls the Vercel deployment could ship JavaScript that leaks keys. Native apps and code signing reduce this risk but don't eliminate it.
- **No forward secrecy within an epoch.** If a device's keys are stolen, the attacker can read that device's conversations up to the next key rotation. The Signal protocol's per-message ratchet avoids this, at the cost of much more complex multi-device and group handling.
- **Browser support:** Chrome 137+, Edge 137+, Firefox 129+, Safari 17+. It needs a secure context (HTTPS, or `localhost` in development).

### Upgrading existing accounts

Accounts created before encryption still work. On their first login after the upgrade, the browser generates their keys and replaces the stored password hash. Messages sent before the upgrade stay unencrypted, as they are on the server, and show without a lock. For a clean start, drop the database and let the seed run again (see the deploy notes).

## Security notes

> **Rotate these credentials now.** The 2023 code committed them to this public repository, and they remain in git history:
> - the MongoDB Atlas user password (hard-coded in `server/index.js`)
> - the HiveMQ username/password (in `.env` files and in the React bundle)
> - the old `jwt_Secret`
>
> Deleting the files does not remove them from history. Change the passwords in Atlas and HiveMQ, or delete those users. The new code reads everything from `server/.env`, which is now git-ignored.

What changed in 2.0:

- No secrets in code or in the client bundle. Environment variables are validated at startup.
- The broker credentials no longer ship to the browser, so clients can't publish to any topic as anyone. Only the server emits messages.
- Every route checks conversation membership. The old API trusted `from`/`to` in the request body, so any logged-in user could read or delete anyone's chat.
- Only senders can edit messages, and only senders or group admins can delete them. The old update endpoint could edit the last message of any chat.
- Input is validated with zod. Search input is regex-escaped (prevents ReDoS). Registration no longer returns the password hash.
- Login is rate-limited and uses timing-safe comparisons. Messages and uploads are rate-limited.
- Uploads use a MIME allow-list (no SVG or HTML) and random file names. They are only served to logged-in users, and non-media files download instead of rendering.
- Helmet security headers and a strict Content-Security-Policy are applied.

## API overview

All routes are under `/api`. Everything except auth requires the session cookie.

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/auth/prelogin` | Key-derivation salt for a username or email (a fake, stable one for unknown users) |
| POST | `/auth/register`, `/auth/login`, `/auth/logout` | Session lifecycle (the password field carries the derived auth secret) |
| GET | `/auth/session` | Current user or `null` |
| POST | `/auth/password` | Change password (new auth secret, salt and re-encrypted key vault) |
| GET | `/keys` | My wrapped conversation keys, with their creators' signing keys |
| GET / POST | `/conversations/:id/keys[?epoch]` | Fetch or publish a conversation key epoch (one signed copy per member) |
| GET / PATCH | `/users`, `/users/me` | Search the people I can reach, update profile (name, about, photo, phone, email) and privacy (who sees the phone and email) |
| GET | `/users/:id` | Someone's profile, with their phone and email only if they let me see them |
| POST | `/organization`, `/organization/join`, `/organization/leave`, `/organization/request/cancel` | Create, ask to join with an invite code, leave, withdraw the request |
| GET / POST / DELETE | `/organization/requests`, `/organization/requests/:userId` | Requests to join; let someone in or decline (owner) |
| POST / DELETE | `/organization/code`, `/organization/people/:userId` | New invite code, remove someone (owner) |
| GET / DELETE | `/notifications`, `/notifications/:id` | My notifications with the unseen count; remove one, or all that don't wait for an answer |
| POST / DELETE | `/push/token` | Register this phone for push notifications (`{ token, sound, format }`; answers whether the server sends pushes), or stop |
| GET / DELETE | `/calls[?before]`, `/calls/:id` | My calls, newest first (and whether a relay is set); remove one, or all, from my list |
| POST | `/calls/decline` | Decline a call from the phone's ringing screen (`{ token }` from the call's push; no session needed) |
| POST | `/push/delivered` | A phone confirms a push arrived (`{ ack }`, the signed receipt from the push; no session needed) |
| POST | `/notifications/seen` | Mark everything seen (the badge clears on all my devices) |
| POST | `/uploads` | Upload one file (`file` field), returns an attachment descriptor |
| GET | `/conversations` | My conversations with unread counts |
| POST | `/conversations/direct`, `/conversations/group` | Open a direct chat, create a group |
| PATCH | `/conversations/:id`, `/conversations/:id/prefs` | Group details (admin), pin/mute (me) |
| POST / DELETE / PATCH | `/conversations/:id/members[/:userId]` | Add, remove/leave, change role |
| POST | `/conversations/:id/clear` | Clear history for me |
| DELETE | `/conversations/:id?scope=me\|everyone` | Delete a chat for me (leave, for a group) or for every member |
| GET | `/conversations/:id/messages?before&after&thread` | Paginated timeline or a thread |
| GET | `/conversations/:id/media[/summary]`, `/pins` | Shared media/files/links/voice, pinned messages |
| POST | `/conversations/:id/messages` | Send an encrypted envelope (`e2ee`, public attachment parts, `replyTo`, `threadRoot`); plaintext is refused |
| PATCH / DELETE | `/messages/:id` | Edit, delete for everyone |
| POST | `/messages/:id/reactions`, `/messages/:id/pin` | Toggle reaction, toggle pin |
| GET / POST | `/saved` | My saved items and wrapped key; add an item |
| PUT | `/saved/key` | Store my wrapped key for Saved (once) |
| PATCH / DELETE | `/saved/:id` | Edit or pin, delete |
| GET / POST | `/conversations/:id/pads` | Notepads I can see in this chat; create one |
| GET / PATCH / DELETE | `/pads/:id` | Read a page; title, sharing and editors (owner); delete (owner) |
| POST | `/pads/:id/updates`, `/pads/:id/merge` | Store an encrypted change; replace older changes with one (editors) |
| POST | `/pads/:id/ask` | Ask the owner for edit access |
| GET | `/moments?side=`, `/moments/audience?side=` | Current moments I can see (mine included); the people a new one would reach, with their keys |
| POST | `/moments` | Share one for 24 hours: its encrypted envelope and its key wrapped for me and each person |
| POST | `/moments/:id/seen` | I watched it (its owner is told) |
| GET / DELETE | `/moments/:id/views`, `/moments/:id` | Who saw mine; delete mine early |
| POST / GET | `/moments/:id/comments` | Comment on someone's moment (encrypted, for its owner only); the comments on mine |
| GET | `/music?q=`, `/music/:id/stream` | Songs for moments from Apple's library (the country's top songs without `q`); on to a song's 30-second preview at Apple |

Socket events from the server: `message:new`, `message:updated`, `conversation:new|updated|removed`, `receipt`, `delivered:all`, `typing`, `presence`, `presence:init`, `user:updated`, `account:updated`, `moment:new|removed|seen|comment`. The client sends `typing` and `read`.
