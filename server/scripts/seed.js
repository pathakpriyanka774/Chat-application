/**
 * Demo workspace for local development.
 *   npm run seed            # refuses if users already exist
 *   npm run seed -- --reset # wipes users, conversations, chat_messages and uploaded files first
 *   npm run seed -- --if-empty  # seeds only a database with no users; allowed in production
 *                               # (Render runs this before starting, so a new deployment gets demo data)
 *
 * Log in as  demo / password123
 */
import zlib from "node:zlib";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { connectDB, disconnectDB } from "../src/config/db.js";
import { env } from "../src/config/env.js";
import { Conversation, directKeyFor } from "../src/models/Conversation.js";
import { ConversationKey } from "../src/models/ConversationKey.js";
import { Organization } from "../src/models/Organization.js";
import { Notification } from "../src/models/Notification.js";
import { PushToken } from "../src/models/PushToken.js";
import { Moment } from "../src/models/Moment.js";
import { Pad, PadUpdate } from "../src/models/Pad.js";
import { SavedItem } from "../src/models/SavedItem.js";
import { Message } from "../src/models/Message.js";
import * as e2ee from "../src/shared/e2ee-core.js";
import { randomFileName, removeAllFiles, saveBuffer } from "../src/services/storage.js";
import { User } from "../src/models/User.js";
import { extractLinks } from "../src/utils/http.js";

const reset = process.argv.includes("--reset");
const ifEmpty = process.argv.includes("--if-empty");
if (env.isProd && !ifEmpty) throw new Error("Refusing to seed a production database (use --if-empty)");
if (reset && ifEmpty) throw new Error("--reset and --if-empty can't be combined");

/* ------------------------------------------------------------------ assets */

// Files are generated up front, then encrypted (each with its own key, exactly like the
// browser does) and written to storage once the database is connected. The key and IV
// end up inside the encrypted message that carries the attachment.
const pendingFiles = [];
const store = (buf, ext) => {
  const filename = randomFileName(ext);
  const key = e2ee.b64(e2ee.randomBytes(32));
  const iv = e2ee.b64(e2ee.randomBytes(12));
  pendingFiles.push({ buf, filename, key, iv });
  return { url: `/uploads/${filename}`, size: buf.length + 16, key, iv };
};

async function encryptWith(buf, keyB64, ivB64) {
  const key = await crypto.subtle.importKey("raw", e2ee.unb64(keyB64), "AES-GCM", false, ["encrypt"]);
  return Buffer.from(await crypto.subtle.encrypt({ name: "AES-GCM", iv: e2ee.unb64(ivB64) }, key, buf));
}

function png(w, h, paint) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const row = y * (w * 3 + 1);
    for (let x = 0; x < w; x++) {
      const [r, g, b] = paint(x, y);
      raw[row + 1 + x * 3] = r;
      raw[row + 2 + x * 3] = g;
      raw[row + 3 + x * 3] = b;
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * Math.max(0, Math.min(1, t))));
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

/** Layered-mountain landscape illustration. */
function landscape(w, h, p) {
  const [skyTop, skyBottom, sun, ...layers] = p.map(hex);
  const sunX = w * 0.68;
  const sunY = h * 0.36;
  const ridges = layers.map((_, i) => ({
    base: h * (0.5 + i * 0.13),
    a1: 18 + i * 6,
    f1: 0.012 + i * 0.004,
    a2: 9,
    f2: 0.037 + i * 0.01,
    ph: i * 1.7,
  }));
  return png(w, h, (x, y) => {
    let c = mix(skyTop, skyBottom, y / (h * 0.75));
    const d = Math.hypot(x - sunX, y - sunY);
    if (d < 34) c = sun;
    else if (d < 90) c = mix(c, sun, ((90 - d) / 56) * 0.25);
    for (let i = 0; i < ridges.length; i++) {
      const r = ridges[i];
      const top = r.base + Math.sin(x * r.f1 + r.ph) * r.a1 + Math.sin(x * r.f2 + r.ph * 2) * r.a2;
      if (y > top) c = mix(layers[i], [0, 0, 0], ((y - top) / h) * 0.35);
    }
    return c;
  });
}

/** Soft gradient blobs, like an out-of-focus workshop photo. */
function blobs(w, h, colors, seed) {
  const rnd = (() => {
    let s = seed;
    return () => ((s = (s * 16807) % 2147483647) / 2147483647);
  })();
  const pts = colors.slice(1).map((c) => ({ c: hex(c), x: rnd() * w, y: rnd() * h, r: 80 + rnd() * 160 }));
  const bg = hex(colors[0]);
  return png(w, h, (x, y) => {
    let c = bg;
    for (const p of pts) {
      const d = Math.hypot(x - p.x, y - p.y);
      if (d < p.r) c = mix(c, p.c, (1 - d / p.r) ** 1.6);
    }
    return c;
  });
}

/** Speech-like WAV + its waveform peaks. */
function voiceNote(seconds, seed) {
  const rate = 8000;
  const n = seconds * rate;
  const pcm = Buffer.alloc(n * 2);
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const env = new Float32Array(n);
  for (let t = 0.15 * rate; t < n - 0.2 * rate; ) {
    const len = (0.12 + rnd() * 0.22) * rate;
    const amp = 0.35 + rnd() * 0.6;
    for (let i = 0; i < len && t + i < n; i++) env[Math.floor(t + i)] = amp * Math.sin((Math.PI * i) / len);
    t += len + (rnd() < 0.25 ? 0.35 : 0.05) * rate;
  }
  const peaks = new Array(48).fill(0);
  for (let i = 0; i < n; i++) {
    const f0 = 150 + 40 * Math.sin(i / 1800);
    const ph = (2 * Math.PI * f0 * i) / rate;
    const v = env[i] * (0.6 * Math.sin(ph) + 0.25 * Math.sin(2 * ph) + 0.1 * Math.sin(3 * ph) + 0.05 * (rnd() - 0.5));
    pcm.writeInt16LE(Math.round(v * 22000), i * 2);
    const b = Math.floor((i / n) * peaks.length);
    peaks[b] = Math.max(peaks[b], Math.abs(v));
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  const max = Math.max(...peaks) || 1;
  return { buf: Buffer.concat([header, pcm]), waveform: peaks.map((p) => +(0.08 + (p / max) * 0.92).toFixed(3)), duration: seconds };
}

function pdf(title, lines) {
  const esc = (t) => t.replace(/[()\\]/g, "\\$&");
  const text = [`BT /F1 26 Tf 72 700 Td (${esc(title)}) Tj ET`, ...lines.map((l, i) => `BT /F1 13 Tf 72 ${660 - i * 22} Td (${esc(l)}) Tj ET`)].join("\n");
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets = objs.map((o, i) => {
    const off = out.length;
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return off;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

const image = (buf, w, h, name) => ({ kind: "image", mime: "image/png", name, width: w, height: h, ...store(buf, "png") });
const W = 640;
const H = 420;
const IMG = {
  dawn: image(landscape(W, H, ["#ffd7c2", "#fff1e6", "#ff9f7a", "#c39bd3", "#8e6fc1", "#4b3a8c"]), W, H, "ridge-dawn.png"),
  dusk: image(landscape(W, H, ["#2b2d6e", "#f7a072", "#ffe29a", "#6a4c93", "#3d2c6b", "#1d1640"]), W, H, "valley-dusk.png"),
  mint: image(landscape(W, H, ["#c9f2e7", "#f4fffb", "#ffffff", "#7fd1b9", "#3aa18a", "#1f6b5c"]), W, H, "trail-mint.png"),
  lilac: image(landscape(W, H, ["#d9d4ff", "#f5f3ff", "#fff6d5", "#a99bff", "#7b6cf6", "#4a3fb8"]), W, H, "summit-lilac.png"),
  workshop: image(blobs(W, H, ["#1f1b3a", "#f59e0b", "#6d5ef5", "#ec4899", "#22d3ee"], 7), W, H, "workshop-1.png"),
  board: image(blobs(W, H, ["#f1efff", "#a78bfa", "#fbbf24", "#34d399", "#60a5fa"], 42), W, H, "moodboard.png"),
};
const voice = (seconds, seed) => {
  const v = voiceNote(seconds, seed);
  return { kind: "voice", mime: "audio/wav", name: "voice-message.wav", duration: v.duration, waveform: v.waveform, ...store(v.buf, "wav") };
};
const file = (buf, ext, mime, name) => ({ kind: "file", mime, name, ...store(buf, ext) });

const FILES = {
  spec: file(
    pdf("Design System v2", ["Tokens: color, type, spacing, radius", "Components: 48 updated, 12 new", "Motion: 3 durations, 2 curves", "Owner: Maya Chen"]),
    "pdf",
    "application/pdf",
    "Design-system-v2.pdf"
  ),
  research: file(
    Buffer.from("participant,task,success,time_s\nP1,onboarding,yes,42\nP2,onboarding,no,118\nP3,onboarding,yes,37\nP4,search,yes,21\n"),
    "csv",
    "text/csv",
    "usability-round-3.csv"
  ),
  brief: file(pdf("Q1 Research Brief", ["Goal: reduce time-to-first-message", "Method: 8 moderated sessions", "Timeline: 3 weeks"]), "pdf", "application/pdf", "Q1-research-brief.pdf"),
};

/* --------------------------------------------------------------------- data */

await connectDB();
if (reset) {
  await Promise.all([User.deleteMany({}), Conversation.deleteMany({}), Message.deleteMany({}), ConversationKey.deleteMany({}), SavedItem.deleteMany({}), Pad.deleteMany({}), Organization.deleteMany({}), PadUpdate.deleteMany({}), Notification.deleteMany({}), PushToken.deleteMany({}), Moment.deleteMany({}), removeAllFiles()]);
  console.log("[seed] cleared users, conversations, chat_messages");
} else if (await User.estimatedDocumentCount()) {
  if (ifEmpty) {
    console.log("[seed] database already has users, skipping demo data");
    await disconnectDB();
    process.exit(0);
  }
  console.log("[seed] users already exist — run with --reset to wipe and reseed");
  await disconnectDB();
  process.exit(1);
}

// Every demo account gets real end-to-end keys derived from "password123", the same way
// the browser creates them at registration, so the demo logs in and decrypts normally.
const PASSWORD = "password123";
const ID = {}; // username -> { publicKeys, keys }
const people = [
  ["demo", "Aanya Sharma", "Product designer · coffee first ☕"],
  ["maya", "Maya Chen", "Design systems lead"],
  ["arjun", "Arjun Mehta", "Engineering manager"],
  ["sofia", "Sofia Alvarez", "UX researcher · plant parent"],
  ["noah", "Noah Bennett", "Frontend engineer"],
  ["lena", "Lena Fischer", "Content designer"],
  ["kai", "Kai Tanaka", "Design intern → designer 🎉"],
  ["zara", "Zara Ahmed", "Motion designer"],
  ["ethan", "Ethan Brooks", "Backend engineer"],
  ["ivy", "Ivy Laurent", "Product manager"],
];
const now = Date.now();
const U = {};
for (const [username, displayName, bio] of people) {
  const kdf = e2ee.newKdfParams();
  const { authSecret, vaultKey } = await e2ee.deriveAccountKeys(PASSWORD, kdf);
  const identity = await e2ee.generateIdentity();
  ID[username] = { publicKeys: identity.publicKeys, keys: await e2ee.importIdentity(identity.secret) };
  U[username] = await User.create({
    username,
    displayName,
    bio,
    email: `${username}@chitchat.dev`,
    password: await bcrypt.hash(authSecret, 10),
    kdf,
    publicKeys: identity.publicKeys,
    keyVault: await e2ee.sealVault(vaultKey, identity.secret),
    lastSeen: new Date(now - Math.random() * 6 * 3600_000),
  });
}
const nameOf = (userId) => Object.keys(U).find((k) => String(U[k]._id) === String(userId));

// One key per conversation (epoch 1), wrapped for every member by the creator.
const CONV_KEYS = new Map(); // convId -> CryptoKey
const keyDocs = [];
async function keyConversation(conv) {
  const raw = e2ee.newConversationKey();
  const creator = nameOf(conv.createdBy);
  for (const p of conv.participants) {
    const member = nameOf(p.user);
    const entry = await e2ee.wrapConversationKey({
      raw,
      convId: String(conv._id),
      epoch: 1,
      recipientId: String(p.user),
      recipientDhPub: ID[member].publicKeys.dh,
      signKey: ID[creator].keys.sign,
    });
    keyDocs.push({ ...entry, conversation: conv._id, epoch: 1, createdBy: conv.createdBy });
  }
  CONV_KEYS.set(String(conv._id), await e2ee.importConversationKey(raw));
  conv.keyEpoch = 1;
  conv.keyEpochMembers = conv.participants.map((p) => p.user);
  await conv.save();
  return conv;
}

const docs = [];
const ago = (min) => new Date(now - min * 60_000);
const reactions = (spec) =>
  Object.entries(spec).flatMap(([emoji, users]) => users.map((u) => ({ emoji, user: U[u]._id })));

function say(conv, who, text, minAgo, extra = {}) {
  const _id = new mongoose.Types.ObjectId();
  const at = ago(minAgo);
  docs.push({ _id, conversation: conv._id, sender: U[who]._id, kind: "user", text, links: extractLinks(text), createdAt: at, updatedAt: at, ...extra });
  return _id;
}
const sys = (conv, who, text, minAgo) => say(conv, who, text, minAgo, { kind: "system" });

async function direct(a, b) {
  return keyConversation(await Conversation.create({
    type: "direct",
    directKey: directKeyFor(U[a]._id, U[b]._id),
    createdBy: U[a]._id,
    participants: [{ user: U[a]._id }, { user: U[b]._id }],
  }));
}
async function group(name, description, admins, members) {
  return keyConversation(await Conversation.create({
    type: "group",
    name,
    description,
    createdBy: U[admins[0]]._id,
    participants: [...admins.map((u) => ({ user: U[u]._id, role: "admin" })), ...members.map((u) => ({ user: U[u]._id }))],
  }));
}

// --- Design crew (group, pinned, busy)
const crew = await group(
  "Design crew",
  "Daily design chatter, crits and wins. Be kind, ship often ✨",
  ["maya", "demo"],
  ["arjun", "sofia", "noah", "lena", "kai"]
);
sys(crew, "maya", 'created the group "Design crew"', 60 * 72);
say(crew, "maya", "I added new flows to our design system. Now you can use them for your projects!", 60 * 26, {
  reactions: reactions({ "👍": ["arjun", "sofia", "noah", "demo"] }),
});
say(crew, "noah", "Here's the updated spec with all the new tokens 👇", 60 * 25, { attachments: [FILES.spec] });
say(crew, "arjun", "Hey everyone! Important news!", 60 * 24);
const kaiNews = say(crew, "arjun", "Our intern Kai has successfully completed the probation period and is now part of our team!", 60 * 24 - 1, {
  reactions: reactions({ "🔥": ["maya", "sofia", "noah", "lena", "demo"], "👏": ["maya", "lena", "noah", "sofia"] }),
});
const congrats = say(crew, "demo", "Kai, my congratulations! I'll be glad to work with you on the new project 😄", 60 * 23, {
  reactions: reactions({ "❤️": ["kai"] }),
});
say(crew, "kai", "Thank you all so much! 🙌 Couldn't have done it without this crew", 60 * 23 - 4, { replyTo: congrats });
say(crew, "sofia", "Workshop moments from today", 60 * 5, { attachments: [IMG.workshop, IMG.board] });
say(crew, "lena", "", 60 * 4, { attachments: [voice(9, 11)] });
const review = say(crew, "maya", "Let's review the onboarding flow tomorrow at 11 — https://www.figma.com/file/onboarding-v3", 60 * 3, {
  reactions: reactions({ "👀": ["arjun", "noah"] }),
});
say(crew, "arjun", "Works for me", 60 * 3 - 5, { threadRoot: review });
say(crew, "sofia", "Can we push to 11:30? I have a research session until 11", 60 * 3 - 8, { threadRoot: review });
say(crew, "maya", "Sure, 11:30 it is 👍", 60 * 3 - 9, { threadRoot: review });
say(crew, "noah", "Research round 3 results are in, onboarding success went from 50% → 75%", 42, { attachments: [FILES.research] });
say(crew, "arjun", "Can someone share the latest icon set? Need it for the release notes", 6);
say(crew, "kai", "On it! Exporting now", 4);
crew.pinnedMessages = [review, kaiNews];

// --- Direct chats
const maya = await direct("demo", "maya");
say(maya, "maya", "Morning! Did you get a chance to look at the new color tokens?", 60 * 30);
say(maya, "demo", "Yes! The indigo scale feels so much calmer now", 60 * 29);
const mayaQ = say(maya, "maya", "Great. Should we deprecate the old violet-600 or keep it as an alias?", 60 * 29 - 3);
say(maya, "demo", "Alias for one release, then remove. Less churn for the eng team", 60 * 28, { replyTo: mayaQ, reactions: reactions({ "💯": ["maya"] }) });
say(maya, "maya", "Love it. I'll write it up in the changelog", 60 * 28 - 2);
say(maya, "demo", "Also — dinner on Friday? 🍜", 35);
say(maya, "maya", "Absolutely, the ramen place again?", 20);

const arjun = await direct("demo", "arjun");
say(arjun, "demo", "Sent you the review notes", 60 * 8);
say(arjun, "arjun", "Thanks! Reading now", 60 * 7);
say(arjun, "arjun", "Hey! We're ready to start the onboarding redesign sprint", 12);
say(arjun, "arjun", "Can you join kickoff at 3?", 11);

const sofia = await direct("demo", "sofia");
say(sofia, "sofia", "I prepared some variants of the empty states for you", 60 * 2);
say(sofia, "sofia", "", 60 * 2 - 1, { attachments: [IMG.lilac] });
say(sofia, "demo", "These are lovely — the second one especially. Let's test it in round 4", 47);

const noah = await direct("demo", "noah");
say(noah, "noah", "Quick update on the composer bug", 60 * 9);
say(noah, "noah", "", 60 * 9 - 1, { attachments: [voice(6, 23)] });
say(noah, "demo", "Perfect, thanks for jumping on it!", 60 * 8);

const lena = await direct("demo", "lena");
say(lena, "lena", "Rewrote the onboarding copy — shorter and friendlier", 60 * 26);
say(lena, "lena", "What do you think?", 60 * 26 - 1);

const zara = await direct("demo", "zara");
say(zara, "zara", "New loading animation is up on the prototype 🌀", 60 * 24 * 3);
say(zara, "demo", "Smooth! Can we make the ease-out a touch longer?", 60 * 24 * 3 - 10);
say(zara, "zara", "Done ✅", 60 * 24 * 2);

const ivy = await direct("demo", "ivy");
say(ivy, "ivy", "Roadmap for Q1 is ready for comments", 60 * 24 * 4);
say(ivy, "ivy", "", 60 * 24 * 4 - 1, { attachments: [FILES.brief] });
say(ivy, "demo", "I think it would be perfect if we pulled voice messages into Q1 👀", 60 * 24 * 4 - 30);

const ethan = await direct("demo", "ethan");
say(ethan, "ethan", "API for read receipts is live on staging", 60 * 24 * 6);
say(ethan, "demo", "🙏 testing it this afternoon", 60 * 24 * 6 - 15);

// --- Weekend hikers (muted group)
const hikers = await group("Weekend hikers", "Trails, snacks and sunrise views ⛰️", ["kai"], ["demo", "zara", "ethan", "ivy"]);
sys(hikers, "kai", 'created the group "Weekend hikers"', 60 * 24 * 9);
say(hikers, "kai", "Sunrise from Saturday 🌄", 60 * 24 * 2, { attachments: [IMG.dawn, IMG.dusk, IMG.mint] });
say(hikers, "zara", "Unreal colors. Same trail next month?", 60 * 24 * 2 - 30, { reactions: reactions({ "🙌": ["kai", "ethan", "demo"] }) });
say(hikers, "ethan", "I'm in. Bringing the good coffee this time", 60 * 24 * 2 - 40);

// --- Research sync
const research = await group("Research sync", "Weekly usability findings", ["sofia"], ["demo", "lena", "noah", "arjun"]);
sys(research, "sofia", 'created the group "Research sync"', 60 * 24 * 14);
say(research, "sofia", "Round 3 plan: 8 sessions, focus on first-message time", 60 * 24 * 5);
say(research, "lena", "I'll prep the scripts 📝", 60 * 24 * 5 - 20);

// Encrypt every user message for its conversation and sign it as its sender. The text,
// file names, sizes in pixels, waveforms and file keys all go inside the ciphertext;
// the server keeps only what it needs to route and list things.
for (const d of docs) {
  if (d.kind !== "user") continue;
  const attachments = d.attachments || [];
  const payload = {
    t: d.text,
    a: attachments.map(({ key, iv, name, mime, width, height, duration, waveform }) => ({ key, iv, name, mime, width, height, duration, waveform })),
  };
  const who = nameOf(d.sender);
  d.e2ee = await e2ee.encryptMessage({
    key: CONV_KEYS.get(String(d.conversation)),
    convId: String(d.conversation),
    senderId: String(d.sender),
    epoch: 1,
    payload,
    signKey: ID[who].keys.sign,
  });
  d.hasLinks = d.links.length > 0;
  d.text = "";
  d.links = [];
  d.attachments = attachments.map(({ kind, url, size }) => ({ kind, url, size, mime: "application/octet-stream" }));
}

await Message.insertMany(docs, { timestamps: false });
await ConversationKey.insertMany(keyDocs);

/* ------------------------------------------- derived state (threads, reads) */

const roots = new Map();
for (const d of docs.filter((x) => x.threadRoot)) {
  const r = roots.get(String(d.threadRoot)) || { count: 0, last: null, users: new Set() };
  r.count++;
  r.last = d.createdAt;
  r.users.add(String(d.sender));
  roots.set(String(d.threadRoot), r);
}
for (const [id, r] of roots) {
  await Message.updateOne({ _id: id }, { $set: { threadCount: r.count, threadLastAt: r.last, threadParticipants: [...r.users] } });
}

/** Mark everything read, except `unread` for a user (messages newer than `sinceMin` minutes ago). */
async function finalize(conv, { unreadFor = {}, pinnedFor = [], mutedFor = [], seenUpTo = {} } = {}) {
  const main = docs.filter((d) => String(d.conversation) === String(conv._id) && !d.threadRoot);
  const last = main.at(-1);
  conv.lastMessage = last._id;
  conv.lastMessageAt = last.createdAt;
  for (const p of conv.participants) {
    const name = Object.keys(U).find((k) => String(U[k]._id) === String(p.user));
    p.lastDeliveredAt = last.createdAt;
    p.lastReadAt = unreadFor[name] ? ago(unreadFor[name]) : seenUpTo[name] ? ago(seenUpTo[name]) : last.createdAt;
    p.pinned = pinnedFor.includes(name);
    p.muted = mutedFor.includes(name);
    p.joinedAt = conv.createdAt;
  }
  await conv.save();
}

await finalize(crew, { unreadFor: { demo: 7 }, pinnedFor: ["demo"] });
await finalize(maya, { pinnedFor: ["demo"] });
await finalize(arjun, { unreadFor: { demo: 13 } });
await finalize(sofia, { seenUpTo: { sofia: 60 } }); // delivered, not yet seen
await finalize(noah);
await finalize(lena, { unreadFor: { demo: 60 * 26 + 1 } });
await finalize(zara);
await finalize(ivy);
await finalize(ethan);
await finalize(hikers, { mutedFor: ["demo"] });
await finalize(research);

for (const f of pendingFiles) {
  await saveBuffer(await encryptWith(f.buf, f.key, f.iv), { filename: f.filename, contentType: "application/octet-stream" });
}

console.log(`[seed] ${people.length} users, ${docs.length} messages, ${pendingFiles.length} files, all end-to-end encrypted. Log in as demo / password123`);
await disconnectDB();
