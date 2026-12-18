/**
 * End-to-end API + realtime tests. Needs a MongoDB; uses a throwaway database.
 *   TEST_MONGO_URL=mongodb://127.0.0.1:27017 npm test
 */
import assert from "node:assert/strict";
import http from "node:http";
import { after, before, describe, test } from "node:test";
import { io as ioClient } from "socket.io-client";

const base = process.env.TEST_MONGO_URL || "mongodb://127.0.0.1:27017";
process.env.MONGO_URL = `${base.replace(/\/$/, "")}/chitchat_test_${process.pid}`;
process.env.JWT_SECRET = "test-secret-" + "x".repeat(32);
process.env.NODE_ENV = "test";

const { connectDB } = await import("../src/config/db.js");
const { createApp } = await import("../src/app.js");
const { initSocket } = await import("../src/socket/index.js");
const mongoose = (await import("mongoose")).default;

let server;
let baseUrl;
const sockets = [];

/** Tiny client with its own cookie jar. */
function client() {
  let cookie = "";
  const call = async (method, path, body, { form } = {}) => {
    const res = await fetch(baseUrl + path, {
      method,
      headers: { ...(cookie && { cookie }), ...(body && !form && { "content-type": "application/json" }) },
      body: form ?? (body ? JSON.stringify(body) : undefined),
    });
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0];
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  return {
    get: (p) => call("GET", p),
    post: (p, b, o) => call("POST", p, b, o),
    patch: (p, b) => call("PATCH", p, b),
    del: (p) => call("DELETE", p),
    get cookie() {
      return cookie;
    },
    socket() {
      const s = ioClient(baseUrl, { extraHeaders: { cookie }, transports: ["websocket"], forceNew: true });
      sockets.push(s);
      return s;
    },
  };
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
  test("register validates input", async () => {
    const r = await alice.post("/api/auth/register", { username: "a", email: "nope", password: "short" });
    assert.equal(r.status, 400);
  });

  test("register sets an httpOnly session cookie and never returns the password", async () => {
    const r = await alice.post("/api/auth/register", { username: "alice", email: "alice@test.dev", password: "password123", displayName: "Alice" });
    assert.equal(r.status, 201);
    assert.equal(r.body.user.password, undefined);
    assert.match(alice.cookie, /^cc_session=/);
    aliceUser = r.body.user;
    bobUser = (await bob.post("/api/auth/register", { username: "bob", email: "bob@test.dev", password: "password123" })).body.user;
    carolUser = (await carol.post("/api/auth/register", { username: "carol", email: "carol@test.dev", password: "password123" })).body.user;
  });

  test("duplicate usernames are rejected case-insensitively", async () => {
    const r = await client().post("/api/auth/register", { username: "ALICE", email: "other@test.dev", password: "password123" });
    assert.equal(r.status, 409);
  });

  test("login by username or email; wrong password is 401", async () => {
    assert.equal((await client().post("/api/auth/login", { identifier: "Alice", password: "password123" })).status, 200);
    assert.equal((await client().post("/api/auth/login", { identifier: "alice@test.dev", password: "password123" })).status, 200);
    assert.equal((await client().post("/api/auth/login", { identifier: "alice", password: "wrong-password" })).status, 401);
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
  test("directory excludes me and treats search as literal text", async () => {
    const r = await alice.get("/api/users");
    assert.deepEqual(r.body.users.map((u) => u.username).sort(), ["bob", "carol"]);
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
  });

  test("non-members cannot read the conversation", async () => {
    assert.equal((await carol.get(`/api/conversations/${direct._id}/messages`)).status, 404);
    assert.equal((await carol.post(`/api/conversations/${direct._id}/messages`, { text: "sneaky" })).status, 404);
  });

  test("message is pushed to the recipient and marked delivered", async () => {
    aSock = alice.socket();
    bSock = bob.socket();
    await Promise.all([connected(aSock), connected(bSock)]);
    await new Promise((r) => setTimeout(r, 150)); // room joins happen after connect

    const incoming = once(bSock, "message:new");
    const delivered = once(aSock, "receipt", (r) => r.userId === bobUser._id && r.lastDeliveredAt);
    const r = await alice.post(`/api/conversations/${direct._id}/messages`, { text: "Hi Bob https://example.com/x", clientId: "c1" });
    assert.equal(r.status, 201);
    assert.equal(r.body.message.clientId, "c1");
    assert.deepEqual(r.body.message.links, ["https://example.com/x"]);
    assert.equal((await incoming).text, "Hi Bob https://example.com/x");
    await delivered;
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
    const reply = await bob.post(`/api/conversations/${direct._id}/messages`, { text: "Hey!", replyTo: first._id });
    assert.equal(reply.body.message.replyTo._id, first._id);
    assert.equal(reply.body.message.replyTo.sender.displayName, "Alice");

    const reacted = await bob.post(`/api/messages/${first._id}/reactions`, { emoji: "🔥" });
    assert.deepEqual(reacted.body.message.reactions, [{ emoji: "🔥", user: bobUser._id }]);
    const unreacted = await bob.post(`/api/messages/${first._id}/reactions`, { emoji: "🔥" });
    assert.equal(unreacted.body.message.reactions.length, 0);

    assert.equal((await bob.patch(`/api/messages/${first._id}`, { text: "hijack" })).status, 403);
    const edited = await alice.patch(`/api/messages/${first._id}`, { text: "Hi Bob (edited)" });
    assert.ok(edited.body.message.editedAt);

    assert.equal((await bob.post(`/api/messages/${first._id}/pin`)).body.pinned, true);
    assert.equal((await alice.get(`/api/conversations/${direct._id}/pins`)).body.items.length, 1);

    assert.equal((await bob.del(`/api/messages/${first._id}`)).status, 403);
    const deleted = await alice.del(`/api/messages/${first._id}`);
    assert.equal(deleted.body.message.deleted, true);
    assert.equal(deleted.body.message.text, "");
    assert.equal((await alice.get(`/api/conversations/${direct._id}/pins`)).body.items.length, 0);
  });

  test("threads stay out of the main timeline", async () => {
    const root = (await alice.post(`/api/conversations/${direct._id}/messages`, { text: "Thread root" })).body.message;
    const updated = once(aSock, "message:updated", (m) => m._id === root._id && m.threadCount === 1);
    await bob.post(`/api/conversations/${direct._id}/messages`, { text: "in thread", threadRoot: root._id });
    await updated;
    const main = (await alice.get(`/api/conversations/${direct._id}/messages`)).body.items;
    assert.ok(!main.some((m) => m.text === "in thread"));
    const thread = (await alice.get(`/api/conversations/${direct._id}/messages?thread=${root._id}`)).body;
    assert.equal(thread.root.threadCount, 1);
    assert.equal(thread.items[0].text, "in thread");
  });

  test("search is scoped and literal", async () => {
    const r = await alice.get(`/api/conversations/${direct._id}/messages/search?q=thread`);
    assert.ok(r.body.items.length >= 1);
    assert.equal((await alice.get(`/api/conversations/${direct._id}/messages/search?q=.*`)).body.items.length, 0);
  });

  test("pagination with before cursor", async () => {
    for (let i = 0; i < 5; i++) await alice.post(`/api/conversations/${direct._id}/messages`, { text: `bulk ${i}` });
    const page1 = (await alice.get(`/api/conversations/${direct._id}/messages?limit=3`)).body;
    assert.equal(page1.items.length, 3);
    assert.equal(page1.hasMore, true);
    assert.equal(page1.items[2].text, "bulk 4");
    const page2 = (await alice.get(`/api/conversations/${direct._id}/messages?limit=3&before=${page1.items[0].createdAt}`)).body;
    assert.equal(page2.items[2].text, "bulk 1");
  });

  test("clear chat only affects me", async () => {
    await bob.post(`/api/conversations/${direct._id}/clear`);
    assert.equal((await bob.get(`/api/conversations/${direct._id}/messages`)).body.items.length, 0);
    assert.ok((await alice.get(`/api/conversations/${direct._id}/messages`)).body.items.length > 0);
  });
});

describe("uploads", () => {
  test("rejects dangerous types, accepts allowed ones, serves only with a session", async () => {
    const svg = new FormData();
    svg.append("file", new Blob(["<svg onload=alert(1)>"], { type: "image/svg+xml" }), "x.svg");
    assert.equal((await alice.post("/api/uploads", null, { form: svg })).status, 400);

    const pdf = new FormData();
    pdf.append("file", new Blob(["%PDF-1.4 test"], { type: "application/pdf" }), "Brief.pdf");
    const up = await alice.post("/api/uploads", null, { form: pdf });
    assert.equal(up.status, 201);
    assert.equal(up.body.attachment.kind, "file");
    assert.equal(up.body.attachment.name, "Brief.pdf");

    const sent = await alice.post(`/api/conversations/${direct._id}/messages`, { attachments: [up.body.attachment] });
    assert.equal(sent.status, 201);
    const summary = await alice.get(`/api/conversations/${direct._id}/media/summary`);
    assert.equal(summary.body.counts.file, 1);

    assert.equal((await fetch(baseUrl + up.body.attachment.url)).status, 401);
    const authed = await fetch(baseUrl + up.body.attachment.url, { headers: { cookie: alice.cookie } });
    assert.equal(authed.status, 200);
    assert.match(authed.headers.get("content-disposition"), /attachment/);
    assert.equal(await authed.text(), "%PDF-1.4 test");

    // Byte ranges (needed for seeking in audio/video) and revalidation.
    const url = baseUrl + up.body.attachment.url;
    const part = await fetch(url, { headers: { cookie: alice.cookie, range: "bytes=5-7" } });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get("content-range"), "bytes 5-7/13");
    assert.equal(await part.text(), "1.4");
    const tail = await fetch(url, { headers: { cookie: alice.cookie, range: "bytes=-4" } });
    assert.equal(await tail.text(), "test");
    assert.equal((await fetch(url, { headers: { cookie: alice.cookie, range: "bytes=99-" } })).status, 416);
    const etag = authed.headers.get("etag");
    assert.equal((await fetch(url, { headers: { cookie: alice.cookie, "if-none-match": etag } })).status, 304);
    assert.equal((await fetch(baseUrl + "/uploads/" + "0".repeat(32) + ".pdf", { headers: { cookie: alice.cookie } })).status, 404);
  });

  test("forged attachment urls are rejected", async () => {
    const r = await alice.post(`/api/conversations/${direct._id}/messages`, {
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
  });

  test("only admins add/remove members or pin", async () => {
    assert.equal((await bob.post(`/api/conversations/${group._id}/members`, { userIds: [carolUser._id] })).status, 403);
    assert.equal((await alice.post(`/api/conversations/${group._id}/members`, { userIds: [carolUser._id] })).status, 200);
    assert.equal((await carol.get(`/api/conversations/${group._id}`)).status, 200);
    const msg = (await carol.post(`/api/conversations/${group._id}/messages`, { text: "hello all" })).body.message;
    assert.equal((await carol.post(`/api/messages/${msg._id}/pin`)).status, 403);
    assert.equal((await bob.del(`/api/conversations/${group._id}/members/${carolUser._id}`)).status, 403);
  });

  test("promote, then last admin leaving promotes someone else", async () => {
    assert.equal((await alice.patch(`/api/conversations/${group._id}/members/${bobUser._id}`, { role: "admin" })).status, 200);
    assert.equal((await alice.del(`/api/conversations/${group._id}/members/${aliceUser._id}`)).status, 204);
    assert.equal((await alice.get(`/api/conversations/${group._id}`)).status, 404);
    const g = (await bob.get(`/api/conversations/${group._id}`)).body.conversation;
    assert.ok(g.participants.some((p) => p.role === "admin"));
    assert.equal((await bob.del(`/api/conversations/${group._id}/members/${carolUser._id}`)).status, 204);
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
