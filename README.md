# ChitChat 2.0

Realtime chat for teams and friends: direct and group conversations, replies, threads, reactions, voice messages, file sharing, pinned messages, read receipts and search.

Version 2.0 is a rebuild of the 2023 assessment project. The client, server, data model and realtime layer were all rewritten. Existing users and messages can be migrated (see [Migrating from 2023](#migrating-from-the-2023-version)).

## Features

| Area | What you get |
| --- | --- |
| Messaging | Realtime delivery, optimistic sending with retry, edit (↑ edits your last message), delete for everyone |
| Replies and threads | WhatsApp-style quoted replies (click to jump) and Slack-style threads in a side panel |
| Reactions | Quick reactions plus a full emoji picker, synced live |
| Read receipts | Sending, sent, delivered and seen, per message, in groups too |
| Presence | Online dots, "last seen", animated typing indicator |
| Voice messages | Record in the browser, waveform playback, 1×/1.5×/2× speed |
| Files | Images (grid and lightbox), PDFs, docs, audio, video, with upload progress, paste and drag-and-drop |
| Pinned messages | Pin bar in the header that cycles through pins; list in the info panel |
| Search | Conversation list and people search; full-text search inside a chat with highlighted matches |
| Groups | Create, rename, describe, set a photo; admins add/remove members and promote/demote; system messages for changes |
| Info panel | Profile or group info, shared Media / Files / Links / Voice with counts, members, mute, pin, clear history |
| Notifications | Minimal in-app toasts, optional sound and desktop notifications, per-chat mute |
| Appearance | Light, dark or system theme; responsive from phone to ultrawide |

Voice and video **calls are not implemented yet**. The buttons are in place and say so.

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
- **The API is always same-origin for the browser.** In development, Vite proxies `/api` and `/uploads`. On Vercel, rewrites forward them to Render. When everything runs on one server, it serves `client/dist` itself. The session cookie therefore always belongs to the site you're on.
- **The socket gets a two-minute ticket.** The client calls `GET /api/auth/socket-token`, which returns a ticket and, when the API lives on another host, its address. The browser connects there directly, because WebSockets can't go through Vercel's proxy. Tickets only open sockets, and the REST API rejects them.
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
│       │   ├── sidebar/        ChatList, ContactsPanel, Calls/Settings/Profile, PeoplePicker
│       │   └── common/         Avatar, Modal, Popover/Menu, Toasts, Lightbox, EmojiPicker (lazy)
│       ├── hooks/              useRealtime (socket → stores), useVoiceRecorder, useMediaQuery
│       ├── lib/                api, socket, formatting, media, receipts, previews
│       ├── pages/              AuthPage, ChatApp
│       ├── store/              auth, chat, ui, toast (zustand)
│       └── styles/             tokens, base, app, chat, panel, auth
├── render.yaml                 Render Blueprint for the server
└── server/
    ├── src/
    │   ├── config/             env (validated), db
    │   ├── models/             User, Conversation, Message
    │   ├── middleware/         auth, validate (zod), upload, error
    │   ├── controllers/        auth, user, conversation, message, upload
    │   ├── services/           chat.service (create/broadcast), serialize (DTOs)
    │   ├── socket/             Socket.IO: auth, rooms, presence, typing, read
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
4. **Demo data.** On its first start, Render loads the demo workspace (log in as `demo` / `password123`), but only while the database has no users. To start without demo data, change Render's start command to `npm start`.

Things to know about the free plans:
- Render sleeps after 15 minutes without traffic. The first visit after that takes about a minute, and the app shows a "Starting the server" note meanwhile.
- Atlas's free cluster holds 512 MB, and uploads count towards it. `MAX_UPLOAD_MB` defaults to 25.
- Moving from the old disk storage: `npm --prefix server run import:uploads` copies `server/uploads/*` into the database.

### Tests

```bash
npm test                                         # uses mongodb://127.0.0.1:27017
TEST_MONGO_URL=mongodb://host:port npm test      # or another MongoDB
```

The suite boots the real app on a random port with a throwaway database. It covers auth, permissions, realtime delivery, receipts, typing, replies, reactions, edits, pins, threads, search, pagination, uploads and group admin rules.

## Migrating from the 2023 version

The new messages live in `chat_messages`; your old `messages` collection is not modified. Users are kept as they are: old passwords still work, and old multiavatar images still display.

```bash
npm --prefix server run migrate:legacy
```

The migration groups old messages into one direct conversation per pair of users and keeps the original timestamps. It is safe to run more than once. Once you've checked the result, you can drop the old `messages` collection.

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
| POST | `/auth/register`, `/auth/login`, `/auth/logout` | Session lifecycle |
| GET | `/auth/session` | Current user or `null` |
| POST | `/auth/password` | Change password |
| GET / PATCH | `/users`, `/users/me` | Directory search, update profile |
| POST | `/uploads` | Upload one file (`file` field), returns an attachment descriptor |
| GET | `/conversations` | My conversations with unread counts |
| POST | `/conversations/direct`, `/conversations/group` | Open a direct chat, create a group |
| PATCH | `/conversations/:id`, `/conversations/:id/prefs` | Group details (admin), pin/mute (me) |
| POST / DELETE / PATCH | `/conversations/:id/members[/:userId]` | Add, remove/leave, change role |
| POST | `/conversations/:id/clear` | Clear history for me |
| GET | `/conversations/:id/messages?before&after&thread` | Paginated timeline or a thread |
| GET | `/conversations/:id/messages/search?q` | Search inside a chat |
| GET | `/conversations/:id/media[/summary]`, `/pins` | Shared media/files/links/voice, pinned messages |
| POST | `/conversations/:id/messages` | Send (text, attachments, `replyTo`, `threadRoot`) |
| PATCH / DELETE | `/messages/:id` | Edit, delete for everyone |
| POST | `/messages/:id/reactions`, `/messages/:id/pin` | Toggle reaction, toggle pin |

Socket events from the server: `message:new`, `message:updated`, `conversation:new|updated|removed`, `receipt`, `delivered:all`, `typing`, `presence`, `presence:init`, `user:updated`. The client sends `typing` and `read`.
