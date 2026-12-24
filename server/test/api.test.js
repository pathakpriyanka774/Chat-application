/**
 * End-to-end API + realtime tests. Needs a MongoDB; uses a throwaway database.
 *   TEST_MONGO_URL=mongodb://127.0.0.1:27017 npm test
 *
 * Test users get real end-to-end keys (shared/e2ee-core.js), so these tests also exercise
 * the encryption scheme against the real API: the server only ever sees ciphertext.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { after, before, describe, test } from "node:test";
import bcrypt from "bcryptjs";
import { io as ioClient } from "socket.io-client";
import * as e2ee from "../src/shared/e2ee-core.js";

const base = process.env.TEST_MONGO_URL || "mongodb://127.0.0.1:27017";
process.env.MONGO_URL = `${base.replace(/\/$/, "")}/chitchat_test_${process.pid}`;
process.env.JWT_SECRET = "test-secret-" + "x".repeat(32);
process.env.NODE_ENV = "test";
// Apple's music library, out of reach (nothing listens there): the tests never go to the internet.
process.env.ITUNES_API = "http://127.0.0.1:9";
process.env.APPLE_CHARTS_API = "http://127.0.0.1:9";
process.env.TRUST_PROXY = "1"; // so every test client can have its own address

const { connectDB } = await import("../src/config/db.js");
const { createApp } = await import("../src/app.js");
const { initSocket } = await import("../src/socket/index.js");
const { Message } = await import("../src/models/Message.js");
const { User } = await import("../src/models/User.js");
const { PushToken } = await import("../src/models/PushToken.js");
const { useTransport } = await import("../src/services/push.js");
const mongoose = (await import("mongoose")).default;

let server;
let baseUrl;
const sockets = [];
const KDF = { iterations: 100_000 }; // the server's minimum; keeps the suite fast

let addresses = 0;

/** Tiny client with its own cookie jar, address and end-to-end keys. */
function client() {
  let cookie = "";
  const address = `10.0.${addresses >> 8}.${addresses++ & 255}`;
  const call = async (method, path, body, { form } = {}) => {
    const res = await fetch(baseUrl + path, {
      method,
      headers: { "x-forwarded-for": address, ...(cookie && { cookie }), ...(body && !form && { "content-type": "application/json" }) },
      body: form ?? (body ? JSON.stringify(body) : undefined),
    });
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0];
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  const c = {
    get: (p) => call("GET", p),
    post: (p, b, o) => call("POST", p, b, o),
    patch: (p, b) => call("PATCH", p, b),
    del: (p) => call("DELETE", p),
    request: call,
    get cookie() {
      return cookie;
    },
    socket() {
      const s = ioClient(baseUrl, { extraHeaders: { cookie }, transports: ["websocket"], forceNew: true });
      sockets.push(s);
      return s;
    },
    id: null,
    identity: null, // { publicKeys, keys: { dh, sign } }
    convKeys: new Map(),
  };

  /** Register the way the browser does: derived secret + sealed private keys. */
  c.register = async ({ username, email, password = "password123", displayName, ...organization }) => {
    const kdf = { ...e2ee.newKdfParams(), ...KDF };
    const { authSecret, vaultKey } = await e2ee.deriveAccountKeys(password, kdf);
    const id = await e2ee.generateIdentity();
    const r = await c.post("/api/auth/register", {
      username,
      email,
      displayName,
      password: authSecret,
      kdf,
      publicKeys: id.publicKeys,
      keyVault: await e2ee.sealVault(vaultKey, id.secret),
      ...organization,
    });
    if (r.status === 201) {
      c.id = r.body.user._id;
      c.identity = { publicKeys: id.publicKeys, keys: await e2ee.importIdentity(id.secret) };
    }
    return r;
  };

  /** Use the current epoch key, creating a new epoch when membership no longer matches. */
  c.epochKey = async (convId) => {
    const conv = (await c.get(`/api/conversations/${convId}`)).body.conversation;
    const members = conv.participants.filter((p) => p.user.publicKeys).map((p) => p.user);
    const covered = new Set(conv.keyEpochMembers);
    const current = conv.keyEpoch && members.length === covered.size && members.every((u) => covered.has(u._id));
    if (current) return { epoch: conv.keyEpoch, key: await c.keyFor(convId, conv.keyEpoch) };

    const epoch = conv.keyEpoch + 1;
    const raw = e2ee.newConversationKey();
    const entries = await Promise.all(
      members.map((u) =>
        e2ee.wrapConversationKey({ raw, convId, epoch, recipientId: u._id, recipientDhPub: u.publicKeys.dh, signKey: c.identity.keys.sign })
      )
    );
    const r = await c.post(`/api/conversations/${convId}/keys`, { epoch, entries });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const key = await e2ee.importConversationKey(raw);
    c.convKeys.set(`${convId}:${epoch}`, key);
    return { epoch, key };
  };

  c.keyFor = async (convId, epoch) => {
    const cached = c.convKeys.get(`${convId}:${epoch}`);
    if (cached) return cached;
    const r = await c.get(`/api/conversations/${convId}/keys?epoch=${epoch}`);
    const entry = r.body.keys?.[0];
    if (!entry) return null;
    const key = await e2ee.unwrapConversationKey({
      entry,
      convId,
      epoch,
      myId: c.id,
      myDhKey: c.identity.keys.dh,
      myDhPub: c.identity.publicKeys.dh,
      creatorSignPub: r.body.creators[entry.createdBy],
    });
    c.convKeys.set(`${convId}:${epoch}`, key);
    return key;
  };

  c.seal = async (convId, payload) => {
    const { epoch, key } = await c.epochKey(convId);
    return e2ee.encryptMessage({ key, convId, senderId: c.id, epoch, payload, signKey: c.identity.keys.sign });
  };

  /** Send an encrypted message (text + optional extra fields). */
  c.send = async (convId, text, extra = {}) =>
    c.post(`/api/conversations/${convId}/messages`, {
      e2ee: await c.seal(convId, { t: text }),
      hasLinks: /https?:\/\//.test(text),
      ...extra,
    });

  /** Decrypt a message DTO; returns its text, or null if I have no key for it. */
  c.read = async (m) => {
    const key = await c.keyFor(m.conversation, m.e2ee.epoch);
    if (!key) return null;
    const { payload, verified } = await e2ee.decryptMessage({
      key,
      convId: m.conversation,
      senderId: m.sender._id,
      e2ee: m.e2ee,
      senderSignPub: m.sender.publicKeys?.sign,
    });
    assert.equal(verified, true, "sender signature must verify");
    return payload.t;
  };
  return c;
}

const once = (socket, event, predicate = () => true, ms = 3000) =>
  new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout waiting for ${event}`)), ms);
    const handler = (payload) => {
      if (!predicate(payload)) return;
      clearTimeout(t);
      socket.off(event, handler);
      resolve(payload);
    };
    socket.on(event, handler);
  });

const connected = (s) => (s.connected ? Promise.resolve() : once(s, "connect"));

before(async () => {
  await connectDB();
  server = http.createServer(createApp());
  initSocket(server);
  await new Promise((r) => server.listen(0, r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  sockets.forEach((s) => s.close());
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  server.closeAllConnections();
  server.close();
});

const alice = client();
const bob = client();
const carol = client();
let aliceUser, bobUser, carolUser, direct;

describe("auth", () => {
  test("register validates input, including the derived secret and key material", async () => {
    assert.equal((await alice.post("/api/auth/register", { username: "a", email: "nope", password: "short" })).status, 400);
    // A raw password instead of the derived secret is refused.
    const r = await alice.post("/api/auth/register", { username: "alice", email: "alice@test.dev", password: "password123" });
    assert.equal(r.status, 400);
  });

  test("register stores public keys and a sealed vault, never the password", async () => {
    const r = await alice.register({ username: "alice", email: "alice@test.dev", displayName: "Alice" });
    assert.equal(r.status, 201);
    assert.equal(r.body.user.password, undefined);
    assert.ok(r.body.user.publicKeys.dh && r.body.user.publicKeys.sign);
    assert.ok(r.body.user.keyVault.ct);
    assert.match(alice.cookie, /^cc_session=/);
    aliceUser = r.body.user;
    bobUser = (await bob.register({ username: "bob", email: "bob@test.dev" })).body.user;
    carolUser = (await carol.register({ username: "carol", email: "carol@test.dev" })).body.user;
  });

  test("duplicate usernames are rejected case-insensitively", async () => {
    assert.equal((await client().register({ username: "ALICE", email: "other@test.dev" })).status, 409);
  });

  test("prelogin gives the salt; login with the derived secret opens the vault", async () => {
    const pre = await client().post("/api/auth/prelogin", { identifier: "Alice" });
    assert.equal(pre.body.kdf.iterations, KDF.iterations);
    const { authSecret, vaultKey } = await e2ee.deriveAccountKeys("password123", pre.body.kdf);
    const fresh = client();
    const r = await fresh.post("/api/auth/login", { identifier: "alice@test.dev", password: authSecret });
    assert.equal(r.status, 200);
    const secret = await e2ee.openVault(vaultKey, r.body.user.keyVault);
    assert.ok(secret.dh && secret.sign);

    const wrong = await e2ee.deriveAccountKeys("wrong-password", pre.body.kdf);
    assert.equal((await client().post("/api/auth/login", { identifier: "alice", password: wrong.authSecret })).status, 401);
  });

  test("prelogin doesn't reveal whether an account exists", async () => {
    const a = await client().post("/api/auth/prelogin", { identifier: "nobody" });
    const b = await client().post("/api/auth/prelogin", { identifier: "nobody" });
    assert.equal(a.status, 200);
    assert.equal(a.body.kdf.salt, b.body.kdf.salt); // stable, like a real account's
  });

  test("an account from before encryption is upgraded on its next login", async () => {
    await User.create({ username: "oldtimer", email: "old@test.dev", password: await bcrypt.hash("oldpass123", 10) });
    assert.deepEqual((await client().post("/api/auth/prelogin", { identifier: "oldtimer" })).body, { legacy: true });
    assert.equal((await client().post("/api/auth/login", { identifier: "oldtimer", password: "oldpass123" })).status, 400);

    const kdf = { ...e2ee.newKdfParams(), ...KDF };
    const { authSecret, vaultKey } = await e2ee.deriveAccountKeys("oldpass123", kdf);
    const id = await e2ee.generateIdentity();
    const upgrade = { password: authSecret, kdf, publicKeys: id.publicKeys, keyVault: await e2ee.sealVault(vaultKey, id.secret) };
    const r = await client().post("/api/auth/login", { identifier: "oldtimer", password: "oldpass123", upgrade });
    assert.equal(r.status, 200);
    assert.equal(r.body.user.publicKeys.dh, id.publicKeys.dh);
    // From now on only the derived secret works.
    assert.equal((await client().post("/api/auth/login", { identifier: "oldtimer", password: authSecret })).status, 200);
    assert.equal((await client().post("/api/auth/login", { identifier: "oldtimer", password: "oldpass123" })).status, 401);
    await User.deleteOne({ username: "oldtimer" });
  });

  test("session endpoint answers visitors without an error", async () => {
    assert.deepEqual((await client().get("/api/auth/session")).body, { user: null });
    assert.equal((await alice.get("/api/auth/session")).body.user.username, "alice");
  });

  test("protected routes require a session", async () => {
    assert.equal((await client().get("/api/conversations")).status, 401);
    assert.equal((await alice.get("/api/auth/me")).body.user.username, "alice");
  });
});

describe("users", () => {
  test("directory excludes me, shares public keys, and treats search as literal text", async () => {
    const r = await alice.get("/api/users");
    assert.deepEqual(r.body.users.map((u) => u.username).sort(), ["bob", "carol"]);
    assert.ok(r.body.users.every((u) => u.publicKeys?.dh && !u.keyVault));
    const evil = await alice.get("/api/users?search=" + encodeURIComponent("(a+)+$"));
    assert.equal(evil.status, 200);
    assert.equal(evil.body.users.length, 0);
  });

  test("profile update", async () => {
    const r = await bob.patch("/api/users/me", { displayName: "Bobby", bio: "hi" });
    assert.equal(r.body.user.displayName, "Bobby");
    assert.equal((await bob.patch("/api/users/me", { avatar: "https://evil.example/x.png" })).status, 400);
  });
});

describe("direct chat + realtime", () => {
  let aSock, bSock;

  test("open direct conversation is idempotent", async () => {
    const r1 = await alice.post("/api/conversations/direct", { userId: bobUser._id });
    const r2 = await bob.post("/api/conversations/direct", { userId: aliceUser._id });
    assert.equal(r1.status, 201);
    assert.equal(r2.status, 200);
    assert.equal(r1.body.conversation._id, r2.body.conversation._id);
    direct = r1.body.conversation;
    assert.equal(direct.keyEpoch, 0);
  });

  test("non-members cannot read the conversation or its keys", async () => {
    assert.equal((await carol.get(`/api/conversations/${direct._id}/messages`)).status, 404);
    assert.equal((await carol.get(`/api/conversations/${direct._id}/keys`)).status, 404);
    const fake = { v: 1, epoch: 1, iv: "AAAAAAAAAAAAAAAA", ct: "AAAA", sig: "AAAA" };
    assert.equal((await carol.post(`/api/conversations/${direct._id}/messages`, { e2ee: fake })).status, 404);
  });

  test("plaintext is refused, and so is a key the conversation doesn't use", async () => {
    assert.equal((await alice.post(`/api/conversations/${direct._id}/messages`, { text: "plain" })).status, 400);
    const fake = { v: 1, epoch: 1, iv: "AAAAAAAAAAAAAAAA", ct: "AAAA", sig: "AAAA" };
    const r = await alice.post(`/api/conversations/${direct._id}/messages`, { e2ee: fake });
    assert.equal(r.status, 409);
    assert.equal(r.body.details.code, "E2EE_STALE_KEY");
  });

  test("key rotation must cover exactly the members, and only one rotation wins", async () => {
    const raw = e2ee.newConversationKey();
    const wrap = (u) =>
      e2ee.wrapConversationKey({ raw, convId: direct._id, epoch: 1, recipientId: u._id, recipientDhPub: u.publicKeys.dh, signKey: alice.identity.keys.sign });
    const onlyMe = await alice.post(`/api/conversations/${direct._id}/keys`, { epoch: 1, entries: [await wrap(aliceUser)] });
    assert.equal(onlyMe.status, 409);
    const withCarol = [await wrap(aliceUser), await wrap(bobUser), await wrap(carolUser)];
    assert.equal((await alice.post(`/api/conversations/${direct._id}/keys`, { epoch: 1, entries: withCarol })).status, 409);
    assert.equal((await alice.post(`/api/conversations/${direct._id}/keys`, { epoch: 2, entries: withCarol.slice(0, 2) })).status, 409);
  });

  test("message is encrypted end to end, pushed live and marked delivered", async () => {
    aSock = alice.socket();
    bSock = bob.socket();
    await Promise.all([connected(aSock), connected(bSock)]);
    await new Promise((r) => setTimeout(r, 150)); // room joins happen after connect

    const incoming = once(bSock, "message:new");
    const delivered = once(aSock, "receipt", (r) => r.userId === bobUser._id && r.lastDeliveredAt);
    const r = await alice.send(direct._id, "Hi Bob https://example.com/x", { clientId: "c1" });
    assert.equal(r.status, 201);
    assert.equal(r.body.message.clientId, "c1");
    assert.equal(r.body.message.text, "");
    assert.equal(r.body.message.hasLinks, true);
    assert.equal(await bob.read(await incoming), "Hi Bob https://example.com/x");
    await delivered;
  });

  test("the database holds ciphertext only", async () => {
    const stored = await Message.find({ conversation: direct._id }).lean();
    assert.ok(stored.length > 0);
    for (const m of stored) {
      assert.equal(m.text, "");
      assert.ok(!JSON.stringify(m).includes("Hi Bob"));
    }
  });

  test("unread count, then read receipt resets it", async () => {
    const list = await bob.get("/api/conversations");
    assert.equal(list.body.conversations[0].unreadCount, 1);
    const receipt = once(aSock, "receipt", (r) => r.userId === bobUser._id && r.lastReadAt);
    const ack = await bSock.timeout(2000).emitWithAck("read", { conversationId: direct._id });
    assert.equal(ack.ok, true);
    await receipt;
    assert.equal((await bob.get("/api/conversations")).body.conversations[0].unreadCount, 0);
  });

  test("typing indicator is relayed to the other member only", async () => {
    const typing = once(bSock, "typing");
    aSock.emit("typing", { conversationId: direct._id, typing: true });
    const t = await typing;
    assert.equal(t.userId, aliceUser._id);
    assert.equal(t.typing, true);
  });

  test("reply, react, edit, pin, delete", async () => {
    const first = (await alice.get(`/api/conversations/${direct._id}/messages`)).body.items[0];
    const reply = await bob.send(direct._id, "Hey!", { replyTo: first._id });
    assert.equal(reply.status, 201);
    assert.equal(reply.body.message.replyTo._id, first._id);
    assert.equal(reply.body.message.replyTo.sender.displayName, "Alice");
    // The quoted preview carries the original ciphertext, which the reader decrypts.
    const quoted = { ...reply.body.message.replyTo, conversation: direct._id };
    assert.equal(await bob.read(quoted), "Hi Bob https://example.com/x");

    const reacted = await bob.post(`/api/messages/${first._id}/reactions`, { emoji: "🔥" });
    assert.deepEqual(reacted.body.message.reactions, [{ emoji: "🔥", user: bobUser._id }]);
    const unreacted = await bob.post(`/api/messages/${first._id}/reactions`, { emoji: "🔥" });
    assert.equal(unreacted.body.message.reactions.length, 0);

    assert.equal((await bob.patch(`/api/messages/${first._id}`, { e2ee: await bob.seal(direct._id, { t: "hijack" }) })).status, 403);
    const edited = await alice.patch(`/api/messages/${first._id}`, { e2ee: await alice.seal(direct._id, { t: "Hi Bob (edited)" }) });
    assert.ok(edited.body.message.editedAt);
    assert.equal(await bob.read(edited.body.message), "Hi Bob (edited)");

    assert.equal((await bob.post(`/api/messages/${first._id}/pin`)).body.pinned, true);
    assert.equal((await alice.get(`/api/conversations/${direct._id}/pins`)).body.items.length, 1);

    assert.equal((await bob.del(`/api/messages/${first._id}`)).status, 403);
    const deleted = await alice.del(`/api/messages/${first._id}`);
    assert.equal(deleted.body.message.deleted, true);
    assert.equal(deleted.body.message.e2ee, null);
    assert.equal((await alice.get(`/api/conversations/${direct._id}/pins`)).body.items.length, 0);
  });

  test("threads stay out of the main timeline", async () => {
    const root = (await alice.send(direct._id, "Thread root")).body.message;
    const updated = once(aSock, "message:updated", (m) => m._id === root._id && m.threadCount === 1);
    await bob.send(direct._id, "in thread", { threadRoot: root._id });
    await updated;
    const main = (await alice.get(`/api/conversations/${direct._id}/messages`)).body.items;
    const texts = await Promise.all(main.filter((m) => m.e2ee).map(alice.read));
    assert.ok(!texts.includes("in thread"));
    const thread = (await alice.get(`/api/conversations/${direct._id}/messages?thread=${root._id}`)).body;
    assert.equal(thread.root.threadCount, 1);
    assert.equal(await alice.read(thread.items[0]), "in thread");
  });

  test("pagination with before cursor", async () => {
    for (let i = 0; i < 5; i++) await alice.send(direct._id, `bulk ${i}`);
    const page1 = (await alice.get(`/api/conversations/${direct._id}/messages?limit=3`)).body;
    assert.equal(page1.items.length, 3);
    assert.equal(page1.hasMore, true);
    assert.equal(await alice.read(page1.items[2]), "bulk 4");
    const page2 = (await alice.get(`/api/conversations/${direct._id}/messages?limit=3&before=${page1.items[0].createdAt}`)).body;
    assert.equal(await alice.read(page2.items[2]), "bulk 1");
  });

  test("links tab finds encrypted messages that contain links", async () => {
    const summary = (await alice.get(`/api/conversations/${direct._id}/media/summary`)).body.counts;
    assert.equal(summary.link, 0); // the only message with a link was deleted
    await bob.send(direct._id, "see https://chitchat.dev");
    assert.equal((await alice.get(`/api/conversations/${direct._id}/media/summary`)).body.counts.link, 1);
    assert.equal((await alice.get(`/api/conversations/${direct._id}/media?kind=link`)).body.items.length, 1);
  });

  test("clear chat only affects me", async () => {
    await bob.post(`/api/conversations/${direct._id}/clear`);
    assert.equal((await bob.get(`/api/conversations/${direct._id}/messages`)).body.items.length, 0);
    assert.ok((await alice.get(`/api/conversations/${direct._id}/messages`)).body.items.length > 0);
  });
});

describe("uploads", () => {
  test("encrypted files are stored opaque and decrypt for members", async () => {
    const svg = new FormData();
    svg.append("file", new Blob(["<svg onload=alert(1)>"], { type: "image/svg+xml" }), "x.svg");
    assert.equal((await alice.post("/api/uploads", null, { form: svg })).status, 400);

    const plain = new TextEncoder().encode("%PDF-1.4 secret brief");
    const enc = await e2ee.encryptFile(plain);
    const form = new FormData();
    form.append("kind", "file");
    form.append("file", new Blob([enc.data], { type: "application/octet-stream" }), "blob");
    const up = await alice.post("/api/uploads", null, { form });
    assert.equal(up.status, 201);
    assert.equal(up.body.attachment.kind, "file");
    assert.equal(up.body.attachment.mime, "application/octet-stream");

    const { url, kind, size, mime } = up.body.attachment;
    const payload = { t: "", a: [{ key: enc.key, iv: enc.iv, name: "Brief.pdf", mime: "application/pdf" }] };
    const sent = await alice.post(`/api/conversations/${direct._id}/messages`, {
      e2ee: await alice.seal(direct._id, payload),
      attachments: [{ kind, url, size, mime, name: "leaked-name.pdf" }],
    });
    assert.equal(sent.status, 201);
    assert.equal(sent.body.message.attachments[0].name, undefined, "private fields are dropped");
    assert.equal((await alice.get(`/api/conversations/${direct._id}/media/summary`)).body.counts.file, 1);

    assert.equal((await fetch(baseUrl + url)).status, 401);
    const authed = await fetch(baseUrl + url, { headers: { cookie: bob.cookie } });
    assert.equal(authed.status, 200);
    assert.match(authed.headers.get("content-disposition"), /attachment/);
    const bytes = new Uint8Array(await authed.arrayBuffer());
    assert.ok(!new TextDecoder().decode(bytes).includes("secret brief"));
    assert.equal(new TextDecoder().decode(await e2ee.decryptFile(bytes, enc.key, enc.iv)), "%PDF-1.4 secret brief");

    // Byte ranges and revalidation still work on stored files.
    const part = await fetch(baseUrl + url, { headers: { cookie: alice.cookie, range: "bytes=0-3" } });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get("content-range"), `bytes 0-3/${enc.data.length}`);
    assert.equal((await fetch(baseUrl + url, { headers: { cookie: alice.cookie, range: "bytes=999999-" } })).status, 416);
    const etag = authed.headers.get("etag");
    assert.equal((await fetch(baseUrl + url, { headers: { cookie: alice.cookie, "if-none-match": etag } })).status, 304);
    assert.equal((await fetch(baseUrl + "/uploads/" + "0".repeat(32) + ".pdf", { headers: { cookie: alice.cookie } })).status, 404);
  });

  test("forged attachment urls are rejected", async () => {
    const r = await alice.post(`/api/conversations/${direct._id}/messages`, {
      e2ee: await alice.seal(direct._id, { t: "" }),
      attachments: [{ kind: "image", url: "/uploads/../../etc/passwd" }],
    });
    assert.equal(r.status, 400);
  });
});

describe("groups + admin controls", () => {
  let group;

  test("create group makes creator admin and posts a system message", async () => {
    const r = await alice.post("/api/conversations/group", { name: "Design chat", memberIds: [bobUser._id] });
    assert.equal(r.status, 201);
    group = r.body.conversation;
    assert.equal(group.role, "admin");
    const msgs = (await bob.get(`/api/conversations/${group._id}/messages`)).body.items;
    assert.equal(msgs[0].kind, "system");
    assert.equal((await alice.send(group._id, "before carol joined")).status, 201);
  });

  test("a new member can't see or decrypt earlier messages, and gets the next key", async () => {
    assert.equal((await bob.post(`/api/conversations/${group._id}/members`, { userIds: [carolUser._id] })).status, 403);
    assert.equal((await alice.post(`/api/conversations/${group._id}/members`, { userIds: [carolUser._id] })).status, 200);
    const visible = (await carol.get(`/api/conversations/${group._id}/messages`)).body.items;
    assert.ok(visible.every((m) => !m.e2ee), "earlier encrypted messages are hidden from new members");
    assert.equal((await carol.get(`/api/conversations/${group._id}/keys?epoch=1`)).body.keys.length, 0);

    // Alice's next message starts epoch 2, which includes Carol.
    const msg = (await alice.send(group._id, "welcome carol")).body.message;
    assert.equal(msg.e2ee.epoch, 2);
    assert.equal(await carol.read(msg), "welcome carol");

    const carolMsg = (await carol.send(group._id, "hello all")).body.message;
    assert.equal(await bob.read(carolMsg), "hello all");
    assert.equal((await carol.post(`/api/messages/${carolMsg._id}/pin`)).status, 403);
    assert.equal((await bob.del(`/api/conversations/${group._id}/members/${carolUser._id}`)).status, 403);
  });

  test("a removed member gets no key for what's said after they leave", async () => {
    assert.equal((await alice.del(`/api/conversations/${group._id}/members/${carolUser._id}`)).status, 204);
    const msg = (await bob.send(group._id, "carol is gone")).body.message;
    assert.equal(msg.e2ee.epoch, 3);
    assert.equal(await alice.read(msg), "carol is gone");
    assert.equal((await carol.get(`/api/conversations/${group._id}/keys`)).status, 404);
    const stored = await mongoose.connection.db.collection("conversation_keys").countDocuments({ conversation: new mongoose.Types.ObjectId(group._id), epoch: 3, recipient: new mongoose.Types.ObjectId(carolUser._id) });
    assert.equal(stored, 0);
  });

  test("promote, then last admin leaving promotes someone else", async () => {
    assert.equal((await alice.post(`/api/conversations/${group._id}/members`, { userIds: [carolUser._id] })).status, 200);
    assert.equal((await alice.patch(`/api/conversations/${group._id}/members/${bobUser._id}`, { role: "admin" })).status, 200);
    assert.equal((await alice.del(`/api/conversations/${group._id}/members/${aliceUser._id}`)).status, 204);
    assert.equal((await alice.get(`/api/conversations/${group._id}`)).status, 404);
    const g = (await bob.get(`/api/conversations/${group._id}`)).body.conversation;
    assert.ok(g.participants.some((p) => p.role === "admin"));
    assert.equal((await bob.del(`/api/conversations/${group._id}/members/${carolUser._id}`)).status, 204);
  });
});

describe("chats from before encryption", () => {
  test("a conversation with no key epoch stored gets its first key and accepts messages", async () => {
    const r = await bob.post("/api/conversations/direct", { userId: carolUser._id });
    const convId = r.body.conversation._id;
    // What a chat created by the pre-encryption version looks like in the database.
    await mongoose.connection.collection("conversations").updateOne(
      { _id: new mongoose.Types.ObjectId(convId) },
      { $unset: { keyEpoch: "", keyEpochMembers: "" } }
    );
    const sent = await bob.send(convId, "first encrypted message");
    assert.equal(sent.status, 201, JSON.stringify(sent.body));
    assert.equal(sent.body.message.e2ee.epoch, 1);
    const { items } = (await carol.get(`/api/conversations/${convId}/messages`)).body;
    assert.equal(await carol.read(items.at(-1)), "first encrypted message");
  });
});

describe("deleting chats", () => {
  const dan = client();
  const erin = client();
  let danUser, erinUser;
  const listIds = async (c) => (await c.get("/api/conversations")).body.conversations.map((x) => x._id);
  const directWith = async (c, user) => (await c.post("/api/conversations/direct", { userId: user._id })).body.conversation._id;

  before(async () => {
    danUser = (await dan.register({ username: "dan", email: "dan@test.dev" })).body.user;
    erinUser = (await erin.register({ username: "erin", email: "erin@test.dev" })).body.user;
  });

  test("an unknown scope is rejected, and non-members get 404", async () => {
    const id = await directWith(dan, erinUser);
    assert.equal((await dan.del(`/api/conversations/${id}?scope=nobody`)).status, 400);
    assert.equal((await carol.del(`/api/conversations/${id}?scope=everyone`)).status, 404);
  });

  test("delete for me hides the chat and its history for me only, until a new message", async () => {
    const id = await directWith(dan, erinUser);
    assert.equal((await dan.send(id, "old message")).status, 201);
    const sock = dan.socket();
    await connected(sock);
    await new Promise((r) => setTimeout(r, 150)); // room joins happen after connect
    const removed = once(sock, "conversation:removed");
    assert.equal((await dan.del(`/api/conversations/${id}?scope=me`)).status, 204);
    assert.equal((await removed).reason, "hidden");

    assert.ok(!(await listIds(dan)).includes(id), "gone from my list");
    assert.ok((await listIds(erin)).includes(id), "still in theirs");
    assert.equal((await erin.get(`/api/conversations/${id}/messages`)).body.items.length, 1, "they keep the history");

    assert.equal((await erin.send(id, "are you there?")).status, 201);
    assert.ok((await listIds(dan)).includes(id), "back after a new message");
    const items = (await dan.get(`/api/conversations/${id}/messages`)).body.items;
    assert.deepEqual(await Promise.all(items.map((m) => dan.read(m))), ["are you there?"], "without the old history");
  });

  test("reopening a deleted chat brings it back", async () => {
    const id = await directWith(dan, erinUser);
    await dan.del(`/api/conversations/${id}?scope=me`);
    assert.ok(!(await listIds(dan)).includes(id));
    assert.equal(await directWith(dan, erinUser), id);
    assert.ok((await listIds(dan)).includes(id));
  });

  test("delete for everyone removes the chat, its messages, keys and files for both", async () => {
    const id = await directWith(dan, erinUser);
    const enc = await e2ee.encryptFile(new TextEncoder().encode("photo bytes"));
    const form = new FormData();
    form.append("kind", "image");
    form.append("file", new Blob([enc.data], { type: "application/octet-stream" }), "blob");
    const { url, kind, size, mime } = (await dan.post("/api/uploads", null, { form })).body.attachment;
    const sent = await dan.post(`/api/conversations/${id}/messages`, {
      e2ee: await dan.seal(id, { t: "", a: [{ key: enc.key, iv: enc.iv, name: "p.jpg", mime: "image/jpeg" }] }),
      attachments: [{ kind, url, size, mime }],
    });
    assert.equal(sent.status, 201);
    assert.equal((await fetch(baseUrl + url, { headers: { cookie: erin.cookie } })).status, 200);

    const sock = erin.socket();
    await connected(sock);
    await new Promise((r) => setTimeout(r, 150));
    const removed = once(sock, "conversation:removed", (e) => e.conversationId === id);
    assert.equal((await dan.del(`/api/conversations/${id}?scope=everyone`)).status, 204);
    const event = await removed;
    assert.equal(event.reason, "deleted");
    assert.equal(event.by._id, danUser._id);

    assert.ok(!(await listIds(dan)).includes(id));
    assert.ok(!(await listIds(erin)).includes(id));
    assert.equal((await erin.get(`/api/conversations/${id}/messages`)).status, 404);
    const oid = new mongoose.Types.ObjectId(id);
    assert.equal(await Message.countDocuments({ conversation: oid }), 0);
    assert.equal(await mongoose.connection.collection("conversation_keys").countDocuments({ conversation: oid }), 0);
    assert.equal((await fetch(baseUrl + url, { headers: { cookie: dan.cookie } })).status, 404, "the file is gone");

    // Starting again gives a brand new, empty chat.
    const again = await dan.post("/api/conversations/direct", { userId: erinUser._id });
    assert.equal(again.status, 201);
    assert.notEqual(again.body.conversation._id, id);
  });

  test("in a group, members leave with 'delete for me'; only admins delete it for everyone", async () => {
    const g = (await dan.post("/api/conversations/group", { name: "Book club", memberIds: [erinUser._id, carolUser._id] })).body.conversation;
    assert.equal((await erin.del(`/api/conversations/${g._id}?scope=everyone`)).status, 403);
    assert.equal((await erin.del(`/api/conversations/${g._id}?scope=me`)).status, 204);
    assert.ok(!(await listIds(erin)).includes(g._id), "erin left");
    const members = (await dan.get(`/api/conversations/${g._id}`)).body.conversation.participants.map((p) => p.user._id);
    assert.ok(!members.includes(erinUser._id));

    assert.equal((await dan.del(`/api/conversations/${g._id}?scope=everyone`)).status, 204);
    assert.ok(!(await listIds(carol)).includes(g._id));
    assert.equal((await carol.get(`/api/conversations/${g._id}`)).status, 404);
  });

  test("the last member leaving removes the group", async () => {
    const g = (await dan.post("/api/conversations/group", { name: "Solo", memberIds: [erinUser._id] })).body.conversation;
    await erin.del(`/api/conversations/${g._id}?scope=me`);
    await dan.del(`/api/conversations/${g._id}?scope=me`);
    assert.equal(await mongoose.connection.collection("conversations").countDocuments({ _id: new mongoose.Types.ObjectId(g._id) }), 0);
  });
});

describe("notepads", () => {
  let a, b, outsider, convId, pad, key;
  const REF = "test-notepad-ref";
  const space = `pad:${REF}`;
  const seal = (who, payload) => e2ee.encryptMessage({ key, convId: space, senderId: who.id, epoch: 1, payload, signKey: who.identity.keys.sign });
  const wrap = (raw, to) =>
    e2ee.wrapConversationKey({ raw, convId: space, epoch: 1, recipientId: to.id, recipientDhPub: to.identity.publicKeys.dh, signKey: a.identity.keys.sign });
  const write = async (who, u) => who.post(`/api/pads/${pad._id}/updates`, { e2ee: await seal(who, { k: "u", u }) });
  const next = (s, event) => new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`no ${event}`)), 4000);
    s.once(event, (p) => (clearTimeout(t), resolve(p)));
  });
  const silent = (s, event, ms = 250) => new Promise((resolve, reject) => {
    const fail = () => reject(new Error(`unexpected ${event}`));
    s.once(event, fail);
    setTimeout(() => (s.off(event, fail), resolve()), ms);
  });
  const join = (s) => s.timeout(3000).emitWithAck("pad:join", { padId: pad._id });
  let raw, sa, sb;

  before(async () => {
    [a, b, outsider] = [client(), client(), client()];
    await Promise.all([a, b, outsider].map((c, i) => c.register({ username: `padder${i}`, email: `padder${i}@test.dev` })));
    convId = (await a.post("/api/conversations/direct", { userId: b.id })).body.conversation._id;
    raw = e2ee.newConversationKey();
    key = await e2ee.importConversationKey(raw);
    [sa, sb] = [a.socket(), b.socket()];
    await Promise.all([next(sa, "presence:init"), next(sb, "presence:init")]);
  });

  test("a new notepad is private to its owner", async () => {
    const hush = silent(sb, "pad:changed");
    const r = await a.post(`/api/conversations/${convId}/pads`, { ref: REF, head: await seal(a, { k: "head", title: "Plan" }), key: await wrap(raw, a) });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    pad = r.body.pad;
    await hush;
    assert.equal((await b.get(`/api/conversations/${convId}/pads`)).body.pads.length, 0);
    assert.equal((await b.get(`/api/pads/${pad._id}`)).status, 404);
    assert.equal((await join(sb)).ok, false);
    assert.equal((await write(b, "x")).status, 404);
    assert.equal((await outsider.get(`/api/conversations/${convId}/pads`)).status, 404);
  });

  test("sharing shows it to the other person live, read-only", async () => {
    const shown = next(sb, "pad:changed");
    const r = await a.patch(`/api/pads/${pad._id}`, { shared: true, keys: [await wrap(raw, b)] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const { pad: theirs } = await shown;
    const opened = await e2ee.unwrapConversationKey({
      entry: theirs.key, convId: space, epoch: 1, myId: b.id, myDhKey: b.identity.keys.dh, myDhPub: b.identity.publicKeys.dh, creatorSignPub: theirs.owner.publicKeys.sign,
    });
    assert.equal((await join(sb)).ok, true);
    const live = next(sb, "pad:update");
    assert.equal((await write(a, "first")).status, 201);
    const got = await live;
    const { payload, verified } = await e2ee.decryptMessage({ key: opened, convId: space, senderId: got.by, e2ee: got.e2ee, senderSignPub: a.identity.publicKeys.sign });
    assert.equal(payload.u, "first");
    assert.ok(verified);
    assert.equal((await write(b, "nope")).status, 403);
    assert.equal((await b.patch(`/api/pads/${pad._id}`, { editors: [b.id] })).status, 403);
    assert.equal((await b.del(`/api/pads/${pad._id}`)).status, 403);
    assert.equal((await b.post(`/api/pads/${pad._id}/merge`, { upTo: 1, e2ee: await seal(b, {}) })).status, 403);
  });

  test("a viewer can ask, and be allowed, to edit", async () => {
    const asked = next(sa, "pad:ask");
    assert.equal((await b.post(`/api/pads/${pad._id}/ask`)).status, 204);
    assert.equal((await asked).user._id, b.id);
    await a.patch(`/api/pads/${pad._id}`, { editors: [b.id, outsider.id] });
    const { pad: now } = (await a.get(`/api/pads/${pad._id}`)).body;
    assert.deepEqual(now.editors, [b.id]); // only members of the chat
    await join(sa);
    const live = next(sa, "pad:update");
    assert.equal((await write(b, "second")).status, 201);
    assert.equal((await live).by, b.id);
  });

  test("simultaneous changes are all kept, in order, and can be merged", async () => {
    const r = await Promise.all(Array.from({ length: 10 }, (_, i) => write(i % 2 ? a : b, `p${i}`)));
    assert.ok(r.every((x) => x.status === 201));
    assert.equal(new Set(r.map((x) => x.body.seq)).size, 10);
    const page = (await b.get(`/api/pads/${pad._id}`)).body;
    assert.deepEqual(page.updates.map((u) => u.seq), Array.from({ length: 12 }, (_, i) => i + 1));
    assert.equal(page.authors[b.id], b.identity.publicKeys.sign);
    assert.equal((await a.post(`/api/pads/${pad._id}/merge`, { upTo: 10, e2ee: await seal(a, { k: "u", u: "all" }) })).status, 204);
    // Someone who was slower merges an older stretch: nothing may be lost.
    assert.equal((await b.post(`/api/pads/${pad._id}/merge`, { upTo: 6, e2ee: await seal(b, { k: "u", u: "old" }) })).status, 204);
    const after = (await b.get(`/api/pads/${pad._id}`)).body.updates;
    assert.deepEqual(after.map((u) => [u.seq, u.merged]), [[10, true], [11, false], [12, false]]);
    assert.equal((await e2ee.decryptMessage({ key, convId: space, senderId: a.id, e2ee: after[0].e2ee })).payload.u, "all");
  });

  test("live strokes are passed on, and large pages are accepted", async () => {
    const got = next(sb, "pad:presence");
    sa.emit("pad:presence", { padId: pad._id, e2ee: await seal(a, { k: "p" }) });
    assert.equal((await got).by, a.id);
    assert.equal((await write(a, "x".repeat(400_000))).status, 201);
    assert.equal((await write(a, "x".repeat(3_000_000))).status, 413);
  });

  test("stopping sharing closes it for others", async () => {
    const gone = next(sb, "pad:removed");
    await a.patch(`/api/pads/${pad._id}`, { shared: false });
    assert.equal((await gone).reason, "unshared");
    const hush = silent(sb, "pad:update");
    assert.equal((await write(a, "private again")).status, 201);
    await hush;
    assert.equal((await b.get(`/api/pads/${pad._id}`)).status, 404);
    assert.equal((await write(b, "still?")).status, 404);
  });

  test("notepads go with the chat", async () => {
    assert.equal((await a.del(`/api/conversations/${convId}?scope=everyone`)).status, 204);
    assert.equal(await mongoose.connection.collection("pads").countDocuments({ ref: REF }), 0);
    assert.equal(await mongoose.connection.collection("pad_updates").countDocuments({ _id: { $regex: `^${pad._id}:` } }), 0);
  });
});

describe("saved items", () => {
  const fay = client();
  const gus = client();
  let fayUser, gusUser, key;
  const space = () => `saved:${fay.id}`;
  const seal = (payload) =>
    e2ee.encryptMessage({ key, convId: space(), senderId: fay.id, epoch: 1, payload, signKey: fay.identity.keys.sign });
  const wrap = (c, raw) =>
    e2ee.wrapConversationKey({ raw, convId: `saved:${c.id}`, epoch: 1, recipientId: c.id, recipientDhPub: c.identity.publicKeys.dh, signKey: c.identity.keys.sign });
  const upload = async (c) => {
    const enc = await e2ee.encryptFile(new TextEncoder().encode("file body"));
    const form = new FormData();
    form.append("kind", "file");
    form.append("file", new Blob([enc.data], { type: "application/octet-stream" }), "blob");
    const { url, size } = (await c.post("/api/uploads", null, { form })).body.attachment;
    return { url, size, enc };
  };
  const status = async (c, url) => (await fetch(baseUrl + url, { headers: { cookie: c.cookie } })).status;

  before(async () => {
    fayUser = (await fay.register({ username: "fay", email: "fay@test.dev" })).body.user;
    gusUser = (await gus.register({ username: "gus", email: "gus@test.dev" })).body.user;
  });

  test("the key is set once, and only its owner can open it", async () => {
    assert.deepEqual((await fay.get("/api/saved")).body, { key: null, items: [] });
    const { recipient: _r, ...entry } = await wrap(fay, e2ee.newConversationKey());
    const first = (await fay.request("PUT", "/api/saved/key", entry)).body.key;
    const { recipient: _r2, ...other } = await wrap(fay, e2ee.newConversationKey());
    assert.deepEqual((await fay.request("PUT", "/api/saved/key", other)).body.key, first, "a second tab gets the first key back");
    key = await e2ee.unwrapConversationKey({ entry: first, convId: space(), epoch: 1, myId: fay.id, myDhKey: fay.identity.keys.dh, myDhPub: fay.identity.publicKeys.dh, creatorSignPub: fay.identity.publicKeys.sign });
    await assert.rejects(
      e2ee.unwrapConversationKey({ entry: first, convId: space(), epoch: 1, myId: fay.id, myDhKey: gus.identity.keys.dh, myDhPub: gus.identity.publicKeys.dh, creatorSignPub: fay.identity.publicKeys.sign })
    );
    assert.equal(JSON.stringify((await gus.get("/api/users?search=fay")).body).includes(first.ct), false, "not shown to others");
  });

  test("notes are stored encrypted, pushed to my other tabs, editable and private to me", async () => {
    const sock = fay.socket();
    await connected(sock);
    await new Promise((r) => setTimeout(r, 150));
    const pushed = once(sock, "saved:changed");
    const made = await fay.post("/api/saved", { kind: "note", e2ee: await seal({ title: "Wifi", body: "hunter2" }) });
    assert.equal(made.status, 201);
    const id = made.body.item._id;
    assert.equal((await pushed).item._id, id);
    const raw = JSON.stringify(await mongoose.connection.collection("saved_items").findOne({}));
    assert.ok(!raw.includes("hunter2") && !raw.includes("Wifi"));

    const edited = await fay.patch(`/api/saved/${id}`, { e2ee: await seal({ title: "Wifi", body: "changed" }), pinned: true });
    assert.equal(edited.body.item.pinned, true);
    const { payload, verified } = await e2ee.decryptMessage({ key, convId: space(), senderId: fay.id, e2ee: edited.body.item.e2ee, senderSignPub: fay.identity.publicKeys.sign });
    assert.deepEqual([payload.body, verified], ["changed", true]);

    assert.deepEqual((await gus.get("/api/saved")).body.items, []);
    assert.equal((await gus.patch(`/api/saved/${id}`, { pinned: false })).status, 404);
    assert.equal((await gus.del(`/api/saved/${id}`)).status, 404);
    assert.equal((await fay.del(`/api/saved/${id}`)).status, 204);
  });

  test("bad items are refused", async () => {
    const env = await seal({ title: "x" });
    assert.equal((await fay.post("/api/saved", { kind: "note", title: "plain" })).status, 400, "plaintext");
    assert.equal((await fay.post("/api/saved", { kind: "file", e2ee: env })).status, 400, "file without a file");
    assert.equal((await fay.post("/api/saved", { kind: "note", e2ee: env, file: { url: "/uploads/x.bin" } })).status, 400, "note with a file");
    assert.equal((await fay.post("/api/saved", { kind: "file", e2ee: env, file: { url: `/uploads/${"0".repeat(32)}.bin` } })).status, 400, "unknown file");
  });

  test("a file saved from a chat survives the chat being deleted for everyone", async () => {
    const conv = (await gus.post("/api/conversations/direct", { userId: fayUser._id })).body.conversation._id;
    const kept = await upload(gus);
    const dropped = await upload(gus);
    for (const f of [kept, dropped]) {
      const r = await gus.post(`/api/conversations/${conv}/messages`, { e2ee: await gus.seal(conv, { t: "" }), attachments: [{ kind: "file", url: f.url, size: f.size }] });
      assert.equal(r.status, 201);
    }
    const item = (await fay.post("/api/saved", { kind: "file", file: { url: kept.url, size: kept.size }, e2ee: await seal({ title: "brief.pdf" }) })).body.item;
    assert.equal((await gus.del(`/api/conversations/${conv}?scope=everyone`)).status, 204);
    assert.equal(await status(fay, dropped.url), 404);
    assert.equal(await status(fay, kept.url), 200, "still in Saved");
    assert.equal((await fay.del(`/api/saved/${item._id}`)).status, 204);
    assert.equal(await status(fay, kept.url), 404, "gone once nothing uses it");
  });

  test("deleting a saved file keeps it in chats it was sent to", async () => {
    const conv = (await fay.post("/api/conversations/direct", { userId: gusUser._id })).body.conversation._id;
    const f = await upload(fay);
    const item = (await fay.post("/api/saved", { kind: "file", file: { url: f.url, size: f.size }, e2ee: await seal({ title: "cv.pdf" }) })).body.item;
    const r = await fay.post(`/api/conversations/${conv}/messages`, { e2ee: await fay.seal(conv, { t: "" }), attachments: [{ kind: "file", url: f.url, size: f.size }] });
    assert.equal(r.status, 201);
    assert.equal((await fay.del(`/api/saved/${item._id}`)).status, 204);
    assert.equal(await status(gus, f.url), 200);
  });
});

describe("socket tickets", () => {
  test("a ticket opens a socket without the cookie, but is refused by the REST API", async () => {
    const r = await alice.get("/api/auth/socket-token");
    assert.equal(r.status, 200);
    assert.equal(typeof r.body.token, "string");
    assert.equal((await fetch(baseUrl + "/api/auth/socket-token")).status, 401);

    const s = ioClient(baseUrl, { auth: { token: r.body.token }, transports: ["websocket"], forceNew: true });
    sockets.push(s);
    const init = await once(s, "presence:init");
    assert.ok(Array.isArray(init.online));

    const asBearer = await fetch(baseUrl + "/api/conversations", { headers: { authorization: `Bearer ${r.body.token}` } });
    assert.equal(asBearer.status, 401);

    const bad = ioClient(baseUrl, { auth: { token: "nope" }, transports: ["websocket"], forceNew: true });
    sockets.push(bad);
    const err = await once(bad, "connect_error");
    assert.equal(err.message, "unauthorized");
  });
});

describe("organizations and private accounts", () => {
  const [boss, staff, temp, outsider, hidden, newbie] = [client(), client(), client(), client(), client(), client()];
  const names = async (c, search = "", side) => (await c.get(`/api/users?limit=100&search=${search}${side ? `&side=${side}` : ""}`)).body.users?.map((u) => u.username).sort();
  const openWith = (c, other, side) => c.post("/api/conversations/direct", { userId: other.id, ...(side && { side }) });
  const me = async (c) => (await c.get("/api/auth/me")).body.user;
  let code, bossSocket;

  before(async () => {
    const r = await boss.register({ username: "acmeboss", email: "boss@acme.dev", organizationName: "Acme Labs" });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual([r.body.user.organization.name, r.body.user.organization.isOwner, r.body.user.orgOnly], ["Acme Labs", true, true]);
    code = r.body.user.organization.code;
    await outsider.register({ username: "outsider", email: "out@test.dev" });
    await hidden.register({ username: "hiddenone", email: "hidden@test.dev" });
    bossSocket = boss.socket();
    await connected(bossSocket);
  });

  test("signing up with a code waits for the owner, and sees no one until then", async () => {
    const wrong = await staff.register({ username: "acmestaff", email: "staff@acme.dev", organizationCode: "AAAAA-AAAAA" });
    assert.equal(wrong.status, 400);
    assert.equal(wrong.body.details[0].path, "organizationCode");
    const both = await staff.register({ username: "acmestaff", email: "staff@acme.dev", organizationCode: code, organizationName: "Other" });
    assert.equal(both.status, 400);
    const taken = await staff.register({ username: "acmestaff", email: "staff@acme.dev", organizationName: "acme labs" });
    assert.deepEqual([taken.status, taken.body.details[0].path], [409, "organizationName"]);

    const asked = once(bossSocket, "account:updated", (e) => e.request);
    const r = await staff.register({ username: "acmestaff", email: "staff@acme.dev", organizationCode: ` ${code.toLowerCase().replace("-", " ")} ` });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual([r.body.user.organization, r.body.user.pending.name, r.body.user.orgOnly], [null, "Acme Labs", true]);
    const event = await asked;
    assert.deepEqual([event.request.user.username, event.request.organization, event.user.organization.requests], ["acmestaff", "Acme Labs", 1]);

    // Waiting: no one, and no one finds them.
    assert.equal((await staff.get("/api/users")).status, 403);
    assert.equal((await openWith(staff, outsider)).status, 403);
    assert.equal((await openWith(staff, outsider, "public")).status, 403);
    assert.equal((await staff.get(`/api/users/${outsider.id}`)).status, 404);
    assert.deepEqual(await names(outsider, "acme"), []);
    assert.deepEqual(await names(boss), []);
    assert.equal((await openWith(boss, staff)).status, 404);
  });

  test("only the owner sees and answers requests", async () => {
    assert.equal((await staff.get("/api/organization/requests")).status, 403);
    assert.equal((await outsider.post(`/api/organization/requests/${staff.id}`)).status, 403);
    const list = (await boss.get("/api/organization/requests")).body.requests;
    assert.deepEqual(list.map((x) => [x.user.username, x.orgOnly]), [["acmestaff", true]]);

    const s = staff.socket();
    await connected(s);
    const told = once(s, "account:updated", (e) => e.joined);
    const r = await boss.post(`/api/organization/requests/${staff.id}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((await told).joined, "Acme Labs");
    const now = await me(staff);
    assert.deepEqual([now.organization.name, now.pending], ["Acme Labs", null]);
    assert.deepEqual(Object.keys(now.organization).sort(), ["_id", "isOwner", "name"]);
    assert.equal((await me(boss)).organization.requests, 0);
    assert.equal((await boss.post(`/api/organization/requests/${staff.id}`)).status, 404);
    assert.deepEqual(await names(boss), ["acmestaff"]);
    assert.equal((await staff.post("/api/organization/code")).status, 403);
    assert.equal((await staff.del(`/api/organization/people/${boss.id}`)).status, 403);
  });

  test("no organization is the default, and an organization's own accounts aren't public", async () => {
    assert.equal((await me(outsider)).organization, null);
    assert.deepEqual(await names(outsider, "acme"), []);
    assert.ok((await names(outsider)).includes("hiddenone"));
    assert.equal((await outsider.get(`/api/users/${boss.id}`)).status, 404);
    assert.equal((await boss.get(`/api/users/${outsider.id}`)).status, 404);
    assert.equal((await boss.get("/api/users?side=public")).status, 403);
  });

  test("the sides can't start chats or groups with each other", async () => {
    assert.equal((await openWith(outsider, boss)).status, 404);
    assert.equal((await openWith(boss, outsider)).status, 404);
    assert.equal((await outsider.post("/api/conversations/group", { name: "Mix", memberIds: [hidden.id, boss.id] })).status, 400);
    assert.equal((await outsider.post("/api/conversations/group", { name: "Mix", memberIds: [hidden.id], side: "org" })).status, 403);
    const group = (await boss.post("/api/conversations/group", { name: "Acme", memberIds: [staff.id] })).body.conversation;
    assert.equal(group.orgId, (await me(boss)).organization._id);
    assert.equal((await boss.post(`/api/conversations/${group._id}/members`, { userIds: [outsider.id] })).status, 400);
    assert.equal((await staff.send(group._id, "inside")).status, 201);
    const chat = (await openWith(boss, staff)).body.conversation;
    assert.equal(chat.orgId, group.orgId);
  });

  test("a private account is found only by people it already chats with", async () => {
    assert.equal((await hidden.patch("/api/users/me", { isPrivate: true })).body.user.isPrivate, true);
    assert.ok(!(await names(outsider)).includes("hiddenone"));
    assert.equal((await openWith(outsider, hidden)).status, 404);
    assert.equal((await outsider.post("/api/conversations/group", { name: "Mix", memberIds: [hidden.id] })).status, 400);
    // It can start a chat itself, and from then on that person can reach it.
    const chat = (await openWith(hidden, outsider)).body.conversation;
    assert.equal((await outsider.send(chat._id, "hello")).status, 201);
    assert.ok((await names(outsider)).includes("hiddenone"));
    assert.ok(!(await names(alice)).includes("hiddenone"));
  });

  test("a public account that joins keeps its public side, and has both", async () => {
    await temp.register({ username: "tempworker", email: "temp@test.dev" });
    const chat = (await openWith(temp, outsider)).body.conversation;
    assert.equal(chat.orgId, null);

    // Asked, declined, asked again, let in.
    const r = await temp.post("/api/organization/join", { code });
    assert.deepEqual([r.body.user.organization, r.body.user.pending.name, r.body.user.orgOnly], [null, "Acme Labs", false]);
    assert.ok((await names(temp)).includes("outsider")); // still public meanwhile
    const s = temp.socket();
    await connected(s);
    const declined = once(s, "account:updated", (e) => e.declinedBy);
    assert.equal((await boss.del(`/api/organization/requests/${temp.id}`)).status, 204);
    assert.deepEqual([(await declined).declinedBy, (await me(temp)).pending], ["Acme Labs", null]);
    await temp.post("/api/organization/join", { code });
    const told = once(outsider.socket(), "user:updated", (u) => u._id === temp.id);
    await new Promise((res) => setTimeout(res, 200));
    assert.equal((await boss.post(`/api/organization/requests/${temp.id}`)).status, 200);
    const now = await me(temp);
    assert.deepEqual([now.organization.name, now.orgOnly, (await told).orgId], ["Acme Labs", false, now.organization._id]);
    assert.equal((await temp.post("/api/organization/join", { code })).status, 409);
    assert.equal((await temp.post("/api/organization", { name: "Second" })).status, 409);

    // Each side has its own people, chats and groups.
    assert.deepEqual(await names(temp, "", "org"), ["acmeboss", "acmestaff"]);
    const pub = await names(temp, "", "public");
    assert.ok(pub.includes("outsider") && !pub.includes("acmestaff"));
    assert.deepEqual(await names(temp), pub); // public unless asked
    assert.ok((await names(outsider)).includes("tempworker"));
    assert.ok((await names(boss)).includes("tempworker"));
    assert.equal((await outsider.send(chat._id, "still here")).status, 201);
    assert.equal((await openWith(temp, boss)).status, 404);
    const inside = await openWith(temp, boss, "org");
    assert.equal(inside.status, 201);
    assert.equal(inside.body.conversation.orgId, now.organization._id);
    assert.equal((await openWith(boss, temp)).body.conversation._id, inside.body.conversation._id);
    assert.equal((await temp.post("/api/conversations/group", { name: "Mix", memberIds: [staff.id] })).status, 400);
    const group = (await temp.post("/api/conversations/group", { name: "Team", memberIds: [staff.id], side: "org" })).body.conversation;
    assert.equal(group.orgId, now.organization._id);
    assert.equal((await outsider.get(`/api/users/${temp.id}`)).status, 200);
  });

  test("an account made for an organization can withdraw and become public", async () => {
    await newbie.register({ username: "newbie", email: "newbie@test.dev", organizationCode: code });
    assert.equal((await me(boss)).organization.requests, 1);
    const r = await newbie.post("/api/organization/request/cancel");
    assert.deepEqual([r.body.user.pending, r.body.user.orgOnly, r.body.user.organization], [null, false, null]);
    assert.equal((await me(boss)).organization.requests, 0);
    assert.ok((await names(newbie)).includes("outsider"));
    assert.ok((await names(outsider)).includes("newbie"));
  });

  test("someone removed loses the organization, its people and its groups", async () => {
    const group = (await boss.post("/api/conversations/group", { name: "Project", memberIds: [temp.id, staff.id] })).body.conversation;
    const inside = (await openWith(temp, boss, "org")).body.conversation;
    const outside = (await openWith(temp, outsider, "public")).body.conversation;
    const s = temp.socket();
    await connected(s);
    const told = once(s, "account:updated", (e) => e.removedFrom);
    assert.equal((await boss.del(`/api/organization/people/${temp.id}`)).status, 204);
    const event = await told;
    assert.deepEqual([event.removedFrom, event.user.organization], ["Acme Labs", null]);
    assert.equal((await temp.get(`/api/conversations/${group._id}`)).status, 404);
    assert.equal((await temp.get("/api/users?side=org")).status, 403);
    assert.ok(!(await names(temp, "acme")).length);
    assert.equal((await boss.get(`/api/conversations/${inside._id}`)).status, 200);
    assert.equal((await boss.post(`/api/conversations/${inside._id}/keys`, { epoch: 1, entries: [{ recipient: boss.id, epk: "a", iv: "a", ct: "a", sig: "a" }] })).status, 403);
    assert.equal((await outsider.send(outside._id, "public side untouched")).status, 201);

    // The old code stops working once the owner replaces it.
    const next = (await boss.post("/api/organization/code")).body.user.organization.code;
    assert.notEqual(next, code);
    assert.equal((await temp.post("/api/organization/join", { code })).status, 400);
  });

  test("when the owner leaves someone else takes over; an empty organization goes", async () => {
    const left = (await boss.post("/api/organization/leave")).body.user;
    assert.deepEqual([left.organization, left.orgOnly], [null, false]);
    assert.equal((await me(staff)).organization.isOwner, true);
    assert.equal((await staff.post("/api/organization/leave")).status, 200);
    assert.equal((await boss.post("/api/organization", { name: "ACME Labs" })).status, 201);
  });

  test("accounts and chats from before both sides existed are moved inside their organization", async () => {
    const { migrateSides } = await import("../src/services/organizations.js");
    const { Conversation } = await import("../src/models/Conversation.js");
    const org = (await me(boss)).organization._id;
    const [x, y] = [client(), client()];
    await x.register({ username: "oldx", email: "oldx@test.dev" });
    await y.register({ username: "oldy", email: "oldy@test.dev" });
    const chat = (await openWith(x, y)).body.conversation;
    const withOutsider = (await openWith(x, outsider)).body.conversation;
    const ids = [x.id, y.id].map((id) => new mongoose.Types.ObjectId(id));
    await User.collection.updateMany({ _id: { $in: ids } }, { $set: { organization: new mongoose.Types.ObjectId(org) }, $unset: { orgOnly: "" } });
    await migrateSides();
    await migrateSides(); // twice changes nothing more
    assert.deepEqual([(await me(x)).orgOnly, (await me(y)).orgOnly], [true, true]);
    const moved = await Conversation.findById(chat._id).lean();
    assert.deepEqual([String(moved.organization), moved.directKey.startsWith(`${org}|`)], [org, true]);
    assert.equal((await Conversation.findById(withOutsider._id).lean()).organization, null);
    assert.equal((await openWith(x, y)).body.conversation._id, chat._id);
    assert.equal((await x.send(chat._id, "after the move")).status, 201);
  });
});

describe("notifications", () => {
  const [owner, asker, second, member] = [client(), client(), client(), client()];
  const inbox = async (c) => (await c.get("/api/notifications")).body;
  const mine = async (c, type) => (await inbox(c)).notifications.filter((n) => !type || n.type === type);
  let code, ownerSocket;

  before(async () => {
    const r = await owner.register({ username: "bellowner", email: "bellowner@test.dev", organizationName: "Bell Works" });
    code = r.body.user.organization.code;
    await member.register({ username: "bellmember", email: "bellmember@test.dev" });
    ownerSocket = owner.socket();
    await connected(ownerSocket);
  });

  test("a join request waits in the owner's notifications until it's answered", async () => {
    const live = once(ownerSocket, "notification:new", (n) => n.type === "org.request");
    await asker.register({ username: "bellasker", email: "bellasker@test.dev", organizationCode: code });
    const n = await live;
    assert.deepEqual([n.actor.username, n.organization.name, n.state, n.seen], ["bellasker", "Bell Works", "pending", false]);
    assert.equal((await inbox(owner)).unseen, 1);

    // Looking clears the badge on every device, but the request still waits.
    const other = owner.socket();
    await connected(other);
    const seenElsewhere = once(other, "notifications:seen");
    assert.equal((await owner.post("/api/notifications/seen")).status, 204);
    await seenElsewhere;
    assert.deepEqual([(await inbox(owner)).unseen, (await mine(owner, "org.request"))[0].state], [0, "pending"]);

    // Clearing keeps what still needs an answer.
    assert.equal((await owner.del("/api/notifications")).status, 204);
    assert.equal((await mine(owner, "org.request")).length, 1);

    const settled = once(ownerSocket, "notification:updated", (x) => x._id === n._id);
    assert.equal((await owner.post(`/api/organization/requests/${asker.id}`)).status, 200);
    assert.equal((await settled).state, "approved");
    const [joined] = await mine(asker, "org.joined");
    assert.deepEqual([joined.organization.name, joined.actor.username], ["Bell Works", "bellowner"]);
  });

  test("asking again moves the same request back to the top; withdrawing and declining say so", async () => {
    await second.register({ username: "bellsecond", email: "bellsecond@test.dev" });
    await second.post("/api/organization/join", { code });
    await second.post("/api/organization/request/cancel");
    assert.deepEqual((await mine(owner, "org.request")).map((n) => [n.actor.username, n.state]), [["bellsecond", "withdrawn"], ["bellasker", "approved"]]);

    await second.post("/api/organization/join", { code });
    const requests = await mine(owner, "org.request");
    assert.deepEqual(requests.map((n) => [n.actor.username, n.state, n.seen]), [["bellsecond", "pending", false], ["bellasker", "approved", true]]);
    assert.equal((await owner.del(`/api/organization/requests/${second.id}`)).status, 204);
    assert.equal((await mine(owner, "org.request"))[0].state, "declined");
    assert.equal((await mine(second, "org.declined"))[0].organization.name, "Bell Works");
    // Nobody hears about what they did themselves.
    assert.equal((await mine(owner)).filter((n) => n.actor?.username === "bellowner").length, 0);
  });

  test("group changes reach the person they happened to", async () => {
    const g = (await owner.post("/api/conversations/group", { name: "Bell team", memberIds: [asker.id], side: "org" })).body.conversation;
    assert.ok(g, "group created");
    assert.deepEqual((await mine(asker, "group.added")).map((n) => [n.conversation.name, n.actor.username]), [["Bell team", "bellowner"]]);
    assert.equal((await mine(owner, "group.added")).length, 0);
    await owner.patch(`/api/conversations/${g._id}/members/${asker.id}`, { role: "admin" });
    await owner.patch(`/api/conversations/${g._id}/members/${asker.id}`, { role: "member" });
    assert.equal((await mine(asker, "group.admin")).length, 1);
    await owner.del(`/api/conversations/${g._id}/members/${asker.id}`);
    assert.equal((await mine(asker, "group.removed"))[0].conversation.name, "Bell team");

    const h = (await owner.post("/api/conversations/group", { name: "Short-lived", memberIds: [asker.id], side: "org" })).body.conversation;
    await owner.del(`/api/conversations/${h._id}?scope=everyone`);
    assert.equal((await mine(asker, "group.deleted"))[0].conversation.name, "Short-lived");

    // Leaving yourself tells nobody anything.
    const k = (await owner.post("/api/conversations/group", { name: "Leavers", memberIds: [asker.id], side: "org" })).body.conversation;
    const before = (await mine(owner)).length;
    await asker.del(`/api/conversations/${k._id}/members/${asker.id}`);
    assert.equal((await mine(owner)).length, before);
  });

  test("a notification can be removed only by its owner", async () => {
    const [n] = await mine(asker, "group.removed");
    await owner.del(`/api/notifications/${n._id}`);
    assert.equal((await mine(asker, "group.removed")).length, 1);
    assert.equal((await asker.del(`/api/notifications/${n._id}`)).status, 204);
    assert.equal((await mine(asker, "group.removed")).length, 0);
    assert.equal((await asker.del("/api/notifications/nope")).status, 400);
  });

  test("when the owner leaves, the next one gets the waiting requests", async () => {
    await second.post("/api/organization/join", { code });
    assert.equal((await mine(owner, "org.request"))[0].state, "pending");
    assert.equal((await owner.post("/api/organization/leave")).status, 200);
    assert.equal((await mine(owner, "org.request")).filter((n) => n.state === "pending").length, 0);
    const [handed] = await mine(asker, "org.owner");
    assert.deepEqual([handed.organization.name, handed.actor.username], ["Bell Works", "bellowner"]);
    assert.deepEqual((await mine(asker, "org.request")).map((n) => [n.actor.username, n.state]), [["bellsecond", "pending"]]);
    assert.equal((await asker.post(`/api/organization/requests/${second.id}`)).status, 200);
    assert.equal((await mine(asker, "org.request"))[0].state, "approved");
  });

  test("asking to edit a notepad waits until the owner allows it, and goes with the notepad", async () => {
    const REF = "bell-pad-ref";
    const space = `pad:${REF}`;
    const raw = e2ee.newConversationKey();
    const key = await e2ee.importConversationKey(raw);
    const seal = (who, payload) => e2ee.encryptMessage({ key, convId: space, senderId: who.id, epoch: 1, payload, signKey: who.identity.keys.sign });
    const wrap = (to) =>
      e2ee.wrapConversationKey({ raw, convId: space, epoch: 1, recipientId: to.id, recipientDhPub: to.identity.publicKeys.dh, signKey: member.identity.keys.sign });
    const g = (await member.post("/api/conversations/group", { name: "Pad room", memberIds: [owner.id], side: "public" })).body.conversation;
    const pad = (await member.post(`/api/conversations/${g._id}/pads`, { ref: REF, head: await seal(member, { k: "head", title: "Plan" }), key: await wrap(member) })).body.pad;
    await member.patch(`/api/pads/${pad._id}`, { shared: true, keys: [await wrap(owner)] });
    assert.equal((await owner.post(`/api/pads/${pad._id}/ask`)).status, 204);
    assert.equal((await owner.post(`/api/pads/${pad._id}/ask`)).status, 204); // asking twice: still one
    const asks = await mine(member, "pad.ask");
    assert.deepEqual(asks.map((n) => [n.actor.username, n.state, n.pad, n.conversation.name]), [["bellowner", "pending", pad._id, "Pad room"]]);
    await member.patch(`/api/pads/${pad._id}`, { editors: [owner.id] });
    assert.equal((await mine(member, "pad.ask"))[0].state, "approved");
    assert.equal((await member.del(`/api/pads/${pad._id}`)).status, 204);
    assert.equal((await mine(member, "pad.ask")).length, 0);
  });
});

describe("chat list", () => {
  test("a direct chat counts as started once someone writes in it; a group at once", async () => {
    const [x, y] = [client(), client()];
    await x.register({ username: "listx", email: "listx@test.dev" });
    await y.register({ username: "listy", email: "listy@test.dev" });
    const opened = (await x.post("/api/conversations/direct", { userId: y.id })).body.conversation;
    assert.equal(opened.started, false);
    const theirs = async () => (await y.get("/api/conversations")).body.conversations.find((c) => c._id === opened._id);
    assert.equal((await theirs()).started, false);
    assert.equal((await y.send(opened._id, "hi")).status, 201);
    assert.equal((await theirs()).started, true);
    const group = (await x.post("/api/conversations/group", { name: "Fresh", memberIds: [y.id] })).body.conversation;
    assert.equal(group.started, true);
  });
});

describe("shared crypto module", () => {
  test("client and server copies of e2ee-core.js are identical", () => {
    const client = new URL("../../client/src/lib/e2ee-core.js", import.meta.url);
    const server = new URL("../src/shared/e2ee-core.js", import.meta.url);
    if (!fs.existsSync(client)) return; // the client folder isn't deployed with the server
    assert.equal(fs.readFileSync(server, "utf8"), fs.readFileSync(client, "utf8"));
  });
});

describe("push notifications", () => {
  const [pia, quinn, rae] = [client(), client(), client()];
  const TOKEN = "phone-of-quinn-" + "q".repeat(40);
  const OTHER = "phone-of-rae-" + "r".repeat(40);
  let sent = [];
  let waiting = [];
  let gone = new Set(); // tokens Firebase no longer knows
  let chat;

  /** The next push (or none within ms). */
  const nextPush = (ms = 1500) =>
    new Promise((resolve) => {
      const take = (m) => (clearTimeout(t), resolve(m));
      const t = setTimeout(() => {
        waiting = waiting.filter((w) => w !== take);
        resolve(null);
      }, ms);
      waiting.push(take);
    });

  before(async () => {
    useTransport(async (messages) => {
      sent.push(...messages);
      for (const m of messages) waiting.shift()?.(m);
      return messages.map((m) => (gone.has(m.token) ? { success: false, error: { code: "messaging/registration-token-not-registered" } } : { success: true }));
    });
    await pia.register({ username: "pushpia", email: "pushpia@test.dev", displayName: "Pia" });
    await quinn.register({ username: "pushquinn", email: "pushquinn@test.dev", displayName: "Quinn" });
    await rae.register({ username: "pushrae", email: "pushrae@test.dev", displayName: "Rae" });
    chat = (await pia.post("/api/conversations/direct", { userId: quinn.id })).body.conversation._id;
  });
  after(() => useTransport(null));

  test("a phone registers its address; nonsense is refused, and it says whether the server pushes", async () => {
    assert.equal((await quinn.post("/api/push/token", { token: "short" })).status, 400);
    const r = await quinn.post("/api/push/token", { token: TOKEN, sound: true });
    assert.deepEqual([r.status, r.body], [200, { enabled: true }]);
    assert.equal(await PushToken.countDocuments({ token: TOKEN }), 1);
    assert.equal((await client().post("/api/push/token", { token: TOKEN })).status, 401);
  });

  test("a message to someone with no ChitChat open wakes their phone, without its words", async () => {
    const push = nextPush();
    await pia.send(chat, "the secret plan");
    const m = await push;
    assert.ok(m, "pushed");
    assert.equal(m.token, TOKEN);
    assert.deepEqual(m.notification, { title: "Pia", body: "New message" });
    assert.deepEqual(Object.keys(m.data).sort(), ["ack", "conversationId"]);
    assert.equal(m.data.conversationId, chat);
    assert.deepEqual([m.android.notification.tag, m.android.notification.channelId, m.android.priority], [chat, "messages", "high"]);
    assert.ok(!JSON.stringify(m).includes("secret"));
  });

  test("unread messages are counted", async () => {
    const push = nextPush();
    await pia.send(chat, "and another");
    assert.equal((await push).notification.body, "2 new messages");
  });

  test("the phone is pushed even while they're online (Android hides it while the app is on screen)", async () => {
    const s = quinn.socket();
    await connected(s);
    const push = nextPush();
    await pia.send(chat, "seen live");
    assert.ok(await push);
    s.close();
  });

  test("the health check says whether push works", async () => {
    assert.deepEqual((await client().get("/api/health")).body, { ok: true, push: { on: true, project: "test" }, calls: { relay: "none" } });
  });

  test("muted chats, thread replies and their own messages don't push", async () => {
    await quinn.patch(`/api/conversations/${chat}/prefs`, { muted: true });
    let push = nextPush(600);
    await pia.send(chat, "muted");
    assert.equal(await push, null);
    await quinn.patch(`/api/conversations/${chat}/prefs`, { muted: false });

    const root = (await quinn.send(chat, "a thread")).body.message;
    push = nextPush(600);
    await pia.send(chat, "in the thread", { threadRoot: root._id });
    assert.equal(await push, null);
  });

  test("photos say so; sound off on that phone uses the quiet channel", async () => {
    await quinn.post("/api/push/token", { token: TOKEN, sound: false });
    const s = quinn.socket(); // reading the chat clears the unread count
    await connected(s);
    assert.equal((await s.emitWithAck("read", { conversationId: chat })).ok, true);
    s.close();
    await new Promise((r) => setTimeout(r, 100));

    const enc = await e2ee.encryptFile(new Uint8Array(64));
    const form = new FormData();
    form.append("kind", "image");
    form.append("file", new Blob([enc.data], { type: "application/octet-stream" }), "blob");
    const up = await pia.post("/api/uploads", null, { form });
    assert.equal(up.status, 201, JSON.stringify(up.body));
    const { url, kind, size, mime } = up.body.attachment;
    const push = nextPush();
    const r = await pia.post(`/api/conversations/${chat}/messages`, {
      e2ee: await pia.seal(chat, { t: "", a: [{ key: enc.key, iv: enc.iv, name: "beach.jpg", mime: "image/jpeg" }] }),
      attachments: [{ kind, url, size, mime }],
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const m = await push;
    assert.deepEqual([m.notification.body, m.android.notification.channelId], ["Photo", "messages-quiet"]);
  });

  test("notifications push too, opening the notifications screen", async () => {
    const push = nextPush();
    await pia.post("/api/conversations/group", { name: "Push party", memberIds: [quinn.id] });
    const m = await push;
    assert.deepEqual([m.notification.title, m.data.open], ["Pia added you to Push party", "notifications"]);
  });

  test("an address goes with whoever signed in on that phone last, and turning off removes it", async () => {
    await rae.post("/api/push/token", { token: TOKEN });
    assert.equal(String((await PushToken.findOne({ token: TOKEN })).user), rae.id);
    assert.equal((await quinn.request("DELETE", "/api/push/token", { token: TOKEN })).status, 204);
    assert.equal(await PushToken.countDocuments({ token: TOKEN }), 1, "not Quinn's to remove");
    await rae.request("DELETE", "/api/push/token", { token: TOKEN });
    assert.equal(await PushToken.countDocuments({ token: TOKEN }), 0);
  });

  test("signing out on the phone stops it there", async () => {
    await rae.post("/api/push/token", { token: OTHER });
    assert.equal((await rae.post("/api/auth/logout", { pushToken: OTHER })).status, 204);
    assert.equal(await PushToken.countDocuments({ token: OTHER }), 0);
  });

  test("an address Firebase has forgotten is dropped", async () => {
    await quinn.post("/api/push/token", { token: OTHER });
    gone.add(OTHER);
    const push = nextPush();
    await pia.send(chat, "anyone there?");
    assert.ok(await push);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(await PushToken.countDocuments({ token: OTHER }), 0);
  });

  test("an app that can be woken gets data it shows itself, with a receipt for each message", async () => {
    const PHONE = "phone-that-wakes-" + "w".repeat(40);
    await quinn.post("/api/push/token", { token: PHONE, sound: true, format: "data" });
    const push = nextPush();
    const sent = (await pia.send(chat, "wake up")).body.message;
    const m = await push;
    assert.equal(m.token, PHONE);
    assert.equal(m.notification, undefined, "Android doesn't show it: the app does");
    assert.deepEqual([m.data.title, m.data.tag, m.data.channel, m.data.conversationId, m.android.priority], ["Pia", chat, "messages", chat, "high"]);
    assert.match(m.data.ack, new RegExp(`^${quinn.id}\\.${chat}\\.${new Date(sent.createdAt).getTime()}\\.`));
    assert.ok(!JSON.stringify(m).includes("wake up"));
  });

  test("the phone's receipt shows the message as delivered to the sender, live", async () => {
    const PHONE = "phone-that-wakes-" + "w".repeat(40);
    const { Conversation } = await import("../src/models/Conversation.js");
    const delivered = async () => (await Conversation.findById(chat).lean()).participants.find((p) => String(p.user) === quinn.id).lastDeliveredAt;
    const push = nextPush();
    const sent = (await pia.send(chat, "did it arrive?")).body.message;
    const m = await push;
    assert.equal(m.token, PHONE);
    assert.ok((await delivered()) < new Date(sent.createdAt), "not delivered yet: Quinn's app is closed");

    const s = pia.socket();
    await connected(s);
    const tick = once(s, "receipt", (r) => r.userId === quinn.id && r.lastDeliveredAt);
    const phone = client(); // no session: the receipt is enough
    assert.equal((await phone.post("/api/push/delivered", { ack: m.data.ack })).status, 204);
    const r = await tick;
    assert.deepEqual([r.conversationId, new Date(r.lastDeliveredAt).getTime()], [chat, new Date(sent.createdAt).getTime()]);
    assert.equal((await delivered()).getTime(), new Date(sent.createdAt).getTime());

    // Again, or an older one: nothing goes back in time and nothing more is said.
    assert.equal((await phone.post("/api/push/delivered", { ack: m.data.ack })).status, 204);
    assert.equal((await delivered()).getTime(), new Date(sent.createdAt).getTime());
    s.close();
  });

  test("a forged, altered or stale receipt is refused", async () => {
    const { deliveryAck } = await import("../src/services/push.js");
    const phone = client();
    const good = deliveryAck(quinn.id, chat, Date.now());
    const [u, c, at, sig] = good.split(".");
    for (const ack of [
      `${u}.${c}.${Number(at) + 1}.${sig}`, // a later time with the old signature
      `${pia.id}.${c}.${at}.${sig}`, // someone else
      `${u}.${c}.${at}.${"A".repeat(43)}`,
      deliveryAck(quinn.id, chat, Date.now() - 4 * 86_400_000), // days old
      "nonsense",
    ]) {
      assert.equal((await phone.post("/api/push/delivered", { ack })).status, 400, ack);
    }
    assert.equal((await phone.post("/api/push/delivered", { ack: good })).status, 204);
  });

  test("muted chats and thread replies reach an app that can be woken silently, just to deliver", async () => {
    await quinn.patch(`/api/conversations/${chat}/prefs`, { muted: true });
    const push = nextPush();
    await pia.send(chat, "quietly");
    const m = await push;
    assert.deepEqual([m.data.silent, m.data.title, m.android.priority, m.notification], ["1", undefined, "normal", undefined]);
    assert.ok(m.data.ack);
    assert.equal(sent.filter((x) => x.data?.silent && !x.data.ack).length, 0);
    await quinn.patch(`/api/conversations/${chat}/prefs`, { muted: false });
  });

  test("without Firebase set up the server says so and sends nothing", async () => {
    useTransport(null);
    assert.deepEqual((await quinn.post("/api/push/token", { token: TOKEN })).body, { enabled: false });
  });
});

describe("moments", () => {
  let mia, noa, olu, pip, sm, sn, imageMoment, textMoment;
  const space = (ref) => `moment:${ref}`;
  const opened = new Map(); // ref -> raw key, for checking what others can read

  /** Share a moment the way the app does: its own key, wrapped for me and each person in `to`. */
  const share = async (who, to, { kind = "text", payload = { t: "Hello from the beach", bg: 2 }, media, music, ref = e2ee.b64(e2ee.randomBytes(16)) } = {}) => {
    const raw = e2ee.newConversationKey();
    opened.set(ref, raw);
    const key = await e2ee.importConversationKey(raw);
    const keys = await Promise.all(
      [who, ...to].map(async (c) => {
        const { user, ...entry } = await e2ee.wrapConversationKey({ raw, convId: space(ref), epoch: 1, recipientId: c.id, recipientDhPub: c.identity.publicKeys.dh, signKey: who.identity.keys.sign });
        return { recipient: c.id, ...entry };
      })
    );
    const sealed = await e2ee.encryptMessage({ key, convId: space(ref), senderId: who.id, epoch: 1, payload, signKey: who.identity.keys.sign });
    return who.post("/api/moments", { ref, kind, media, music, e2ee: sealed, keys });
  };
  /** Open a moment as `who` would: unwrap their key, decrypt, check the owner's signature. */
  const view = async (who, m) => {
    const key = await e2ee.unwrapConversationKey({ entry: m.key, convId: space(m.ref), epoch: 1, myId: who.id, myDhKey: who.identity.keys.dh, myDhPub: who.identity.publicKeys.dh, creatorSignPub: m.owner.publicKeys.sign });
    const { payload, verified } = await e2ee.decryptMessage({ key, convId: space(m.ref), senderId: m.owner._id, e2ee: m.e2ee, senderSignPub: m.owner.publicKeys.sign });
    assert.equal(verified, true);
    return payload;
  };

  before(async () => {
    [mia, noa, olu, pip] = [client(), client(), client(), client()];
    await Promise.all([mia, noa, olu, pip].map((c, i) => c.register({ username: `momenter${i}`, email: `momenter${i}@test.dev` })));
    const withNoa = (await mia.post("/api/conversations/direct", { userId: noa.id })).body.conversation._id;
    await noa.send(withNoa, "hi Mia");
    await mia.post("/api/conversations/direct", { userId: olu.id }); // opened, nothing said
    [sm, sn] = [mia.socket(), noa.socket()];
    await Promise.all([connected(sm), connected(sn)]);
  });

  test("they reach the people you chat with, nobody else", async () => {
    const r = await mia.get("/api/moments/audience");
    assert.deepEqual(r.body.users.map((u) => u._id), [noa.id]);
    assert.ok(r.body.users[0].publicKeys.dh);
    assert.equal((await share(mia, [noa, pip])).status, 403);
    assert.equal((await share(mia, [olu])).status, 403);
    assert.deepEqual((await noa.get("/api/moments/audience")).body.users.map((u) => u._id), [mia.id]); // and back
  });

  test("a new one shows up live, end to end encrypted, with only your own key", async () => {
    const got = once(sn, "moment:new", (m) => m.owner._id === mia.id);
    const r = await share(mia, [noa], { payload: { t: "Sunset at the pier", bg: 3 } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    textMoment = r.body.moment;
    assert.equal(textMoment.viewCount, 0);
    const live = await got;
    assert.equal(live.key.recipient, noa.id);
    assert.equal(live.seen, false);
    assert.equal((await view(noa, live)).t, "Sunset at the pier");
    assert.ok(Math.abs(new Date(live.expiresAt) - Date.now() - 86_400_000) < 60_000, "a day from now");

    const feed = (await noa.get("/api/moments")).body.moments;
    const fromMia = feed.filter((m) => m.owner._id === mia.id);
    assert.equal(fromMia.length, 1);
    assert.equal(fromMia[0].key.recipient, noa.id);
    assert.equal("viewCount" in fromMia[0], false, "only the owner sees the count");
    assert.deepEqual((await pip.get("/api/moments")).body.moments, []);
    assert.deepEqual((await olu.get("/api/moments")).body.moments, []);

    const { Moment } = await import("../src/models/Moment.js");
    const stored = JSON.stringify(await Moment.findById(textMoment._id).lean());
    assert.ok(!stored.includes("Sunset"), "the server holds ciphertext only");
  });

  test("a key can't be missing, repeated, or the text swapped for a file", async () => {
    const r = await share(mia, [noa]);
    const body = JSON.parse(JSON.stringify(r.body)); // just to have a valid one around
    assert.equal(r.status, 201);
    await mia.del(`/api/moments/${body.moment._id}`);
    const sealed = body.moment.e2ee;
    const own = await e2ee.wrapConversationKey({ raw: e2ee.newConversationKey(), convId: space("x"), epoch: 1, recipientId: noa.id, recipientDhPub: noa.identity.publicKeys.dh, signKey: mia.identity.keys.sign });
    const entry = { recipient: noa.id, epk: own.epk, iv: own.iv, ct: own.ct, sig: own.sig };
    assert.equal((await mia.post("/api/moments", { ref: "abc", kind: "text", e2ee: sealed, keys: [entry] })).status, 400, "own key missing");
    assert.equal((await mia.post("/api/moments", { ref: "abc", kind: "text", e2ee: sealed, keys: [{ ...entry, recipient: mia.id }, { ...entry, recipient: mia.id }] })).status, 400, "repeated");
    assert.equal((await mia.post("/api/moments", { ref: "abc", kind: "image", e2ee: sealed, keys: [{ ...entry, recipient: mia.id }] })).status, 400, "photo without file");
    assert.equal(
      (await mia.post("/api/moments", { ref: "abc", kind: "image", media: { url: `/uploads/${"a".repeat(32)}.bin`, size: 3 }, e2ee: sealed, keys: [{ ...entry, recipient: mia.id }] })).status,
      400,
      "file never uploaded"
    );
  });

  test("seeing one tells its owner once; only they get the list of who saw it", async () => {
    const seen = once(sm, "moment:seen", (e) => e.momentId === textMoment._id);
    assert.equal((await noa.post(`/api/moments/${textMoment._id}/seen`)).status, 204);
    const e = await seen;
    assert.equal(e.viewCount, 1);
    assert.equal(e.user._id, noa.id);
    assert.equal((await noa.post(`/api/moments/${textMoment._id}/seen`)).status, 204); // again: no second view
    assert.equal((await mia.post(`/api/moments/${textMoment._id}/seen`)).status, 204); // the owner's own look doesn't count
    assert.equal((await pip.post(`/api/moments/${textMoment._id}/seen`)).status, 404);

    const views = (await mia.get(`/api/moments/${textMoment._id}/views`)).body.views;
    assert.deepEqual(views.map((v) => v.user._id), [noa.id]);
    assert.equal((await noa.get(`/api/moments/${textMoment._id}/views`)).status, 404);
    assert.equal((await noa.get("/api/moments")).body.moments.find((m) => m._id === textMoment._id).seen, true);
    assert.equal((await mia.get("/api/moments")).body.moments.find((m) => m._id === textMoment._id).viewCount, 1);
  });

  test("comments go to the owner alone, signed and encrypted, and wake their phone without the words", async () => {
    const pushes = [];
    useTransport(async (messages) => (pushes.push(...messages), messages.map(() => ({ success: true }))));
    await mia.post("/api/push/token", { token: "moment-test-token-" + "x".repeat(140), format: "data" });
    const key = await e2ee.unwrapConversationKey({ entry: (await noa.get("/api/moments")).body.moments.find((m) => m._id === textMoment._id).key, convId: space(textMoment.ref), epoch: 1, myId: noa.id, myDhKey: noa.identity.keys.dh, myDhPub: noa.identity.publicKeys.dh, creatorSignPub: mia.identity.publicKeys.sign });
    const say = (who, t) => e2ee.encryptMessage({ key, convId: space(textMoment.ref), senderId: who.id, epoch: 1, payload: { k: "c", t }, signKey: who.identity.keys.sign });

    const got = once(sm, "moment:comment", (e) => e.momentId === textMoment._id);
    const r = await noa.post(`/api/moments/${textMoment._id}/comments`, { e2ee: await say(noa, "Looks lovely!") });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const e = await got;
    assert.equal(e.commentCount, 1);
    assert.equal(e.comment.user._id, noa.id);
    const opened = await e2ee.decryptMessage({ key, convId: space(textMoment.ref), senderId: e.comment.user._id, e2ee: e.comment.e2ee, senderSignPub: e.comment.user.publicKeys.sign });
    assert.deepEqual([opened.verified, opened.payload.t], [true, "Looks lovely!"]);
    await new Promise((r) => setTimeout(r, 100));
    assert.ok(pushes.some((p) => /commented on your moment/.test(p.data?.title || p.notification?.title || "")), "the owner's phone is told");
    assert.ok(!JSON.stringify(pushes).includes("lovely"), "never the words");
    useTransport(null);

    assert.equal((await mia.post(`/api/moments/${textMoment._id}/comments`, { e2ee: await say(mia, "me") })).status, 400, "not on your own");
    assert.equal((await pip.post(`/api/moments/${textMoment._id}/comments`, { e2ee: await say(pip, "hi") })).status, 404, "not shared with them");
    assert.equal((await noa.post(`/api/moments/${textMoment._id}/comments`, { e2ee: { v: 1 } })).status, 400);

    const list = (await mia.get(`/api/moments/${textMoment._id}/comments`)).body.comments;
    assert.deepEqual(list.map((c) => c.user._id), [noa.id]);
    assert.equal((await noa.get(`/api/moments/${textMoment._id}/comments`)).status, 404, "only the owner reads them");
    assert.equal((await mia.get("/api/moments")).body.moments.find((m) => m._id === textMoment._id).commentCount, 1);
    assert.equal("commentCount" in (await noa.get("/api/moments")).body.moments.find((m) => m._id === textMoment._id), false);
    const { Moment } = await import("../src/models/Moment.js");
    assert.ok(!JSON.stringify(await Moment.findById(textMoment._id).lean()).includes("lovely"), "stored encrypted");
  });

  test("a photo moment keeps its file encrypted; deleting it removes both, live", async () => {
    const enc = await e2ee.encryptFile(new TextEncoder().encode("jpeg bytes"));
    const form = new FormData();
    form.append("kind", "image");
    form.append("file", new Blob([enc.data], { type: "application/octet-stream" }), "blob");
    const { url, size } = (await mia.post("/api/uploads", null, { form })).body.attachment;
    const r = await share(mia, [noa], { kind: "image", media: { url, size }, payload: { c: "Lunch", f: { key: enc.key, iv: enc.iv, mime: "image/jpeg" } } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    imageMoment = r.body.moment;
    const live = (await noa.get("/api/moments")).body.moments.find((m) => m._id === imageMoment._id);
    const payload = await view(noa, live);
    assert.equal(payload.c, "Lunch");
    const file = new Uint8Array(await (await fetch(baseUrl + url, { headers: { cookie: noa.cookie } })).arrayBuffer());
    assert.equal(new TextDecoder().decode(await e2ee.decryptFile(file, payload.f.key, payload.f.iv)), "jpeg bytes");

    assert.equal((await noa.del(`/api/moments/${imageMoment._id}`)).status, 404, "not hers");
    const removed = once(sn, "moment:removed", (e) => e.momentId === imageMoment._id);
    assert.equal((await mia.del(`/api/moments/${imageMoment._id}`)).status, 204);
    await removed;
    assert.equal((await fetch(baseUrl + url, { headers: { cookie: noa.cookie } })).status, 404);
    assert.equal((await noa.get("/api/moments")).body.moments.some((m) => m._id === imageMoment._id), false);
  });

  test("a photo's or a video's music is its own encrypted file, deleted with it", async () => {
    const upload = async (text, kind) => {
      const enc = await e2ee.encryptFile(new TextEncoder().encode(text));
      const form = new FormData();
      form.append("kind", kind);
      form.append("file", new Blob([enc.data], { type: "application/octet-stream" }), "blob");
      const { url, size } = (await mia.post("/api/uploads", null, { form })).body.attachment;
      return { enc, url, size };
    };
    const photo = await upload("jpeg bytes", "image");
    const song = await upload("the chosen 15 seconds", "audio");
    const media = { url: photo.url, size: photo.size };
    const music = { url: song.url, size: song.size };
    const f = { key: photo.enc.key, iv: photo.enc.iv, mime: "image/jpeg" };
    const m = { s: "song", title: "Night Drive", artist: "", dur: 15, f: { key: song.enc.key, iv: song.enc.iv, mime: "audio/wav" } };

    const missing = { url: `/uploads/${"a".repeat(32)}.bin`, size: 9 };
    assert.equal((await share(mia, [noa], { kind: "image", media, music: missing, payload: { f, m } })).status, 400, "the music must have been uploaded");

    const r = await share(mia, [noa], { kind: "image", media, music, payload: { c: "", f, m } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const live = (await noa.get("/api/moments")).body.moments.find((x) => x._id === r.body.moment._id);
    assert.deepEqual(live.music, music);
    const payload = await view(noa, live);
    assert.equal(payload.m.title, "Night Drive");
    const file = new Uint8Array(await (await fetch(baseUrl + song.url, { headers: { cookie: noa.cookie } })).arrayBuffer());
    assert.equal(new TextDecoder().decode(await e2ee.decryptFile(file, payload.m.f.key, payload.m.f.iv)), "the chosen 15 seconds");

    assert.equal((await mia.del(`/api/moments/${live._id}`)).status, 204);
    for (const url of [photo.url, song.url]) assert.equal((await fetch(baseUrl + url, { headers: { cookie: noa.cookie } })).status, 404, "both files are gone");

    // A video with music: the music plays instead of its sound.
    const clip = await upload("mp4 bytes", "video");
    const tune = await upload("thirty seconds of a song", "audio");
    const v = await share(mia, [noa], {
      kind: "video",
      media: { url: clip.url, size: clip.size },
      music: { url: tune.url, size: tune.size },
      payload: { c: "", f: { key: clip.enc.key, iv: clip.enc.iv, mime: "video/mp4" }, m: { ...m, dur: 30, f: { key: tune.enc.key, iv: tune.enc.iv, mime: "audio/wav" } } },
    });
    assert.equal(v.status, 201, JSON.stringify(v.body));
    const video = (await noa.get("/api/moments")).body.moments.find((x) => x._id === v.body.moment._id);
    assert.equal(video.kind, "video");
    assert.deepEqual(video.music, { url: tune.url, size: tune.size });
    assert.equal((await view(noa, video)).m.dur, 30);
    assert.equal((await mia.del(`/api/moments/${video._id}`)).status, 204);
    for (const url of [clip.url, tune.url]) assert.equal((await fetch(baseUrl + url, { headers: { cookie: noa.cookie } })).status, 404, "both files are gone");
  });

  test("when the music library can't be reached, it says so (and moments still work)", async () => {
    const r = await mia.get("/api/music?q=sunrise");
    assert.equal(r.status, 502);
    assert.match(r.body.message, /didn't answer/);
    assert.equal((await mia.get("/api/music/123/stream")).status, 502);
    assert.equal((await mia.get("/api/music/not-a-track/stream")).status, 404);
  });

  test("after a day they're hidden at once, then deleted from the database with their files", async () => {
    const { Moment } = await import("../src/models/Moment.js");
    const { sweepMoments } = await import("../src/services/moments.js");
    const enc = await e2ee.encryptFile(new TextEncoder().encode("old clip"));
    const form = new FormData();
    form.append("kind", "video");
    form.append("file", new Blob([enc.data], { type: "application/octet-stream" }), "blob");
    const { url, size } = (await mia.post("/api/uploads", null, { form })).body.attachment;
    const old = (await share(mia, [noa], { kind: "video", media: { url, size }, payload: { f: { key: enc.key, iv: enc.iv, mime: "video/mp4" } } })).body.moment;
    await Moment.updateMany({ _id: { $in: [old._id, textMoment._id] } }, { $set: { expiresAt: new Date(Date.now() - 1000) } });

    for (const who of [mia, noa]) {
      const ids = (await who.get("/api/moments")).body.moments.map((m) => m._id);
      assert.ok(!ids.includes(old._id) && !ids.includes(textMoment._id), "hidden as soon as the day is over");
    }
    assert.equal((await noa.post(`/api/moments/${old._id}/seen`)).status, 404);
    assert.equal((await mia.get(`/api/moments/${old._id}/views`)).status, 404);
    assert.ok((await sweepMoments()) >= 2);
    assert.equal(await Moment.countDocuments({ _id: { $in: [old._id, textMoment._id] } }), 0);
    assert.equal((await fetch(baseUrl + url, { headers: { cookie: mia.cookie } })).status, 404, "the file is gone too");
  });

  test("a side's moments stay on that side", async () => {
    assert.equal((await mia.get("/api/moments?side=org")).status, 403); // not in an organization
    assert.equal((await mia.get("/api/moments?side=nowhere")).status, 400);
  });
});

describe("calls", () => {
  const cal = client();
  const dee = client();
  const eve = client();
  let chat, timings;
  const sent = [];
  const pushes = (type) => sent.filter((m) => m.data?.type === type);
  /** Pushes leave in the background: wait for the next one of a type. */
  const pushed = async (type, after = pushes(type).length) => {
    for (let i = 0; i < 60 && pushes(type).length <= after; i++) await new Promise((r) => setTimeout(r, 25));
    return pushes(type).at(-1);
  };
  const ask = (s, event, payload) => new Promise((resolve) => s.emit(event, payload, resolve));
  const quiet = (s, event, ms = 300) =>
    new Promise((resolve, reject) => {
      const t = setTimeout(() => (s.off(event, fail), resolve()), ms);
      const fail = () => (clearTimeout(t), reject(new Error(`${event} shouldn't have arrived`)));
      s.once(event, fail);
    });
  let cSock, dPhone, dLaptop, eSock;

  before(async () => {
    ({ timings } = await import("../src/socket/calls.js"));
    timings.gap = 0;
    useTransport(async (messages) => {
      sent.push(...messages);
      return messages.map(() => ({ success: true }));
    });
    await cal.register({ username: "callcal", email: "callcal@test.dev", displayName: "Cal" });
    await dee.register({ username: "calldee", email: "calldee@test.dev", displayName: "Dee" });
    await eve.register({ username: "calleve", email: "calleve@test.dev", displayName: "Eve" });
    chat = (await cal.post("/api/conversations/direct", { userId: dee.id })).body.conversation._id;
    await eve.post("/api/conversations/direct", { userId: dee.id });
    await dee.post("/api/push/token", { token: "phone-of-dee-" + "d".repeat(40), format: "data" });
    [cSock, dPhone, dLaptop, eSock] = [cal.socket(), dee.socket(), dee.socket(), eve.socket()];
    await Promise.all([cSock, dPhone, dLaptop, eSock].map(connected));
  });
  after(() => {
    useTransport(null);
    Object.assign(timings, { ring: 45_000, away: 30_000, gap: 2_000 });
  });

  test("a call rings every device and the phone, one answers, offers pass between just those two, and it's logged", async () => {
    const ringing = [once(dPhone, "call:incoming"), once(dLaptop, "call:incoming")];
    const heard = once(cSock, "call:ringing");
    const rang = pushed("call");
    const r = await ask(cSock, "call:invite", { conversationId: chat, kind: "video" });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.direction, "out");
    assert.equal(r.peer._id, dee.id);
    assert.ok(r.iceServers[0].urls.some((u) => u.startsWith("stun:")), "STUN by default");
    const [inc] = await Promise.all(ringing);
    assert.deepEqual([inc.callId, inc.kind, inc.caller.displayName, inc.conversationId], [r.callId, "video", "Cal", chat]);
    await heard;
    const push = await rang;
    assert.equal(push.data.callId, r.callId);
    assert.equal(push.data.channel, "calls");
    assert.equal(push.data.body, "Incoming video call");
    assert.equal(push.android.priority, "high");
    assert.ok(push.android.ttl <= 45_000, "a ring isn't worth delivering late");

    const accepted = once(cSock, "call:accepted");
    const taken = once(dLaptop, "call:taken");
    const stopped = pushed("call-end");
    const a = await ask(dPhone, "call:accept", { callId: r.callId });
    assert.equal(a.ok, true);
    assert.equal(a.peer._id, cal.id);
    await Promise.all([accepted, taken]);
    assert.equal((await ask(dLaptop, "call:accept", { callId: r.callId })).ok, false, "answered on the phone already");
    assert.equal((await stopped).data.silent, "1", "the phone stops ringing, quietly");

    const offer = once(dPhone, "call:signal");
    const notLaptop = quiet(dLaptop, "call:signal");
    cSock.emit("call:signal", { callId: r.callId, data: { sdp: { type: "offer", sdp: "v=0 offer" } } });
    assert.equal((await offer).data.sdp.type, "offer");
    await notLaptop;
    const answer = once(cSock, "call:signal");
    dPhone.emit("call:signal", { callId: r.callId, data: { sdp: { type: "answer", sdp: "v=0 answer" } } });
    assert.equal((await answer).data.sdp.type, "answer");
    const noRelay = quiet(cSock, "call:signal");
    dLaptop.emit("call:signal", { callId: r.callId, data: { candidate: { candidate: "x" } } });
    await noRelay;

    // One call at a time; someone else calling either of them finds them busy.
    assert.match((await ask(cSock, "call:invite", { conversationId: chat, kind: "audio" })).error, /already on a call/);
    const busy = await ask(eSock, "call:invite", { userId: dee.id, kind: "audio" });
    assert.equal(busy.busy, true);
    assert.match(busy.error, /Dee is on another call/);

    const ended = [once(cSock, "call:ended"), once(dPhone, "call:ended")];
    const entry = once(dPhone, "message:new", (m) => m.kind === "call" && m.call.status === "ended");
    cSock.emit("call:end", { callId: r.callId });
    const [e] = await Promise.all(ended);
    assert.equal(e.status, "ended");
    const m = await entry;
    assert.deepEqual([m.sender._id, m.call.kind, m.call.id], [cal.id, "video", r.callId]);

    const list = (await dee.get("/api/calls")).body;
    assert.equal(list.relay, false);
    const [missed, done] = list.items;
    assert.deepEqual([missed.status, missed.reason, missed.direction, missed.peer.username], ["missed", "busy", "in", "calleve"]);
    assert.deepEqual([done._id, done.status, done.direction, done.kind, done.peer.username], [r.callId, "ended", "in", "video", "callcal"]);
    assert.equal((await cal.get("/api/calls")).body.items[0].direction, "out");
    assert.equal((await eve.get("/api/calls")).body.items.length, 1);
  });

  test("calling off before an answer is a missed call for them, with a notification", async () => {
    const r = await ask(cSock, "call:invite", { conversationId: chat, kind: "audio" });
    assert.equal(r.ok, true);
    const missed = pushed("call-end");
    const ended = once(dPhone, "call:ended");
    const entry = once(cSock, "message:new", (m) => m.kind === "call" && m.call.status === "missed");
    cSock.emit("call:end", { callId: r.callId });
    assert.equal((await ended).status, "missed");
    await entry;
    const note = await missed;
    assert.deepEqual([note.data.callId, note.data.title, note.data.body, note.data.open], [r.callId, "Cal", "Missed voice call", "calls"]);
  });

  test("nobody answers: missed when the ringing runs out", async () => {
    timings.ring = 300;
    const r = await ask(cSock, "call:invite", { conversationId: chat, kind: "audio" });
    const ended = await once(cSock, "call:ended");
    assert.deepEqual([ended.callId, ended.status, ended.reason], [r.callId, "missed", "no-answer"]);
    timings.ring = 45_000;
  });

  test("Decline on the phone's ringing screen works without a session, for that call only", async () => {
    const rang = pushed("call");
    const r = await ask(cSock, "call:invite", { conversationId: chat, kind: "audio" });
    const token = (await rang).data.decline;
    const forged = token.slice(0, -2) + (token.endsWith("AA") ? "BB" : "AA");
    assert.equal((await client().post("/api/calls/decline", { token: forged })).status, 204);
    await quiet(cSock, "call:ended");
    const ended = once(cSock, "call:ended");
    assert.equal((await client().post("/api/calls/decline", { token })).status, 204);
    assert.deepEqual([(await ended).callId, (await ended).status], [r.callId, "declined"]);
  });

  test("a call that never connects ends as failed, and the server log says what each side could reach", async () => {
    const r = await ask(cSock, "call:invite", { conversationId: chat, kind: "video" });
    assert.equal((await ask(dPhone, "call:accept", { callId: r.callId })).ok, true);
    const ended = once(dPhone, "call:ended");
    const warn = console.warn;
    const logged = [];
    console.warn = (...a) => logged.push(a.join(" "));
    try {
      cSock.emit("call:end", { callId: r.callId, failed: true, diag: { mine: ["host", "srflx", "unknown", "<b>"], theirs: ["host"], relay: false } });
      assert.deepEqual([(await ended).status, (await ended).reason], ["failed", "connection"]);
    } finally {
      console.warn = warn;
    }
    assert.match(logged.join("\n"), new RegExp(`${r.callId} never connected \\(caller\\): own addresses host,srflx; the other side's host; relay offered: no`));
  });

  test("calls are only for one-to-one chats you're in", async () => {
    const group = (await cal.post("/api/conversations/group", { name: "Call group", memberIds: [dee.id] })).body.conversation._id;
    assert.match((await ask(cSock, "call:invite", { conversationId: group, kind: "audio" })).error, /one-to-one/);
    const theirs = (await eve.get("/api/conversations")).body.conversations.find((c) => c.type === "direct")._id;
    assert.match((await ask(cSock, "call:invite", { conversationId: theirs, kind: "audio" })).error, /one-to-one/);
    assert.match((await ask(cSock, "call:invite", { userId: cal.id, kind: "audio" })).error, /one-to-one/);
  });

  test("a device that drops off the server mid-call picks the call up again; others can't take it over", async () => {
    const r = await ask(cSock, "call:invite", { conversationId: chat, kind: "audio" });
    await ask(dLaptop, "call:accept", { callId: r.callId });
    assert.equal((await ask(dPhone, "call:rejoin", { callId: r.callId })).ok, false, "the laptop still has it");
    assert.equal((await ask(eSock, "call:rejoin", { callId: r.callId })).ok, false);

    timings.away = 400;
    cSock.disconnect();
    const back = cal.socket();
    await connected(back);
    const told = once(dLaptop, "call:rejoined");
    const again = await ask(back, "call:rejoin", { callId: r.callId });
    assert.equal(again.ok, true);
    assert.equal(again.status, "active");
    await told;
    await new Promise((res) => setTimeout(res, 600)); // past the time it had to come back
    const offer = once(dLaptop, "call:signal");
    back.emit("call:signal", { callId: r.callId, data: { sdp: { type: "offer", sdp: "v=0 restart" } } });
    assert.equal((await offer).data.sdp.sdp, "v=0 restart", "still on");

    // Gone for good: the call ends.
    const ended = once(dLaptop, "call:ended");
    back.disconnect();
    assert.deepEqual([(await ended).status, (await ended).reason], ["ended", "connection"]);
    cSock = cal.socket();
    await connected(cSock);
  });

  test("a call can be taken off my list, or the whole list cleared, without touching theirs", async () => {
    const before = (await dee.get("/api/calls")).body.items;
    assert.equal((await dee.del(`/api/calls/${before[0]._id}`)).status, 204);
    assert.equal((await dee.get("/api/calls")).body.items.length, before.length - 1);
    assert.equal((await eve.del(`/api/calls/${before[1]._id}`)).status, 404, "not hers");
    assert.equal((await dee.del("/api/calls")).status, 204);
    assert.equal((await dee.get("/api/calls")).body.items.length, 0);
    assert.ok((await cal.get("/api/calls")).body.items.length >= before.length - 1);
  });
});

describe("phone, email and who sees them", () => {
  const pam = client();
  const ray = client();
  const sal = client();

  before(async () => {
    await pam.register({ username: "contactpam", email: "contactpam@test.dev", displayName: "Pam" });
    await ray.register({ username: "contactray", email: "contactray@test.dev" });
    await sal.register({ username: "contactsal", email: "contactsal@test.dev" });
    await ray.post("/api/conversations/direct", { userId: pam.id });
    await sal.post("/api/conversations/direct", { userId: pam.id });
  });

  test("a phone number is checked and kept in one form; the email can change if it's free", async () => {
    assert.equal((await pam.patch("/api/users/me", { phone: "98765 43210" })).status, 400, "needs the country code");
    const r = await pam.patch("/api/users/me", { phone: "+91 98765-43210" });
    assert.equal(r.status, 200);
    assert.equal(r.body.user.phone, "+919876543210");
    assert.equal((await pam.patch("/api/users/me", { email: "not an email" })).status, 400);
    assert.equal((await pam.patch("/api/users/me", { email: "ContactRay@test.dev" })).status, 409);
    assert.equal((await pam.patch("/api/users/me", { email: " Pam.New@Gmail.com " })).body.user.email, "pam.new@gmail.com");
    const me = (await pam.get("/api/auth/me")).body.user;
    assert.deepEqual([me.phone, me.privacy.phone, me.privacy.email], ["+919876543210", "nobody", "nobody"]);
  });

  test("nobody by default; then everyone, or only the people chosen", async () => {
    const seen = async (who) => (await who.get(`/api/users/${pam.id}`)).body.user.contact;
    assert.deepEqual(await seen(ray), {});
    await pam.patch("/api/users/me", { privacy: { phone: "everyone" } });
    assert.deepEqual(await seen(sal), { phone: "+919876543210" });
    const r = await pam.patch("/api/users/me", { privacy: { phone: "selected", phoneAllow: [ray.id, ray.id, pam.id], email: "selected", emailAllow: [sal.id] } });
    assert.deepEqual(r.body.user.privacy.phoneAllow, [ray.id], "once each, never me");
    assert.deepEqual(await seen(ray), { phone: "+919876543210" });
    assert.deepEqual(await seen(sal), { email: "pam.new@gmail.com" });
    await pam.patch("/api/users/me", { privacy: { phone: "nobody", email: "everyone" } });
    assert.deepEqual(await seen(ray), { email: "pam.new@gmail.com" });
    assert.equal((await pam.patch("/api/users/me", { privacy: { phone: "friends" } })).status, 400);
    assert.equal((await pam.patch("/api/users/me", { privacy: { phoneAllow: ["nope"] } })).status, 400);
    // Clearing the number hides it whatever the setting.
    await pam.patch("/api/users/me", { phone: "", privacy: { phone: "everyone" } });
    assert.deepEqual(await seen(ray), { email: "pam.new@gmail.com" });
  });
});
