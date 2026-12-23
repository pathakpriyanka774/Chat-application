/**
 * Call relays from Cloudflare's TURN service, against a stand-in for its API. Its own file:
 * the relay settings are read once, when the server's config loads.
 */
import assert from "node:assert/strict";
import http from "node:http";
import { after, test } from "node:test";

const asked = [];
let answer = () => ({
  status: 201,
  body: {
    iceServers: [
      { urls: ["stun:stun.cloudflare.com:3478", "stun:stun.cloudflare.com:53"] },
      {
        urls: ["turn:turn.cloudflare.com:3478?transport=udp", "turn:turn.cloudflare.com:53?transport=udp", "turns:turn.cloudflare.com:443?transport=tcp"],
        username: "user-from-cloudflare",
        credential: "secret-from-cloudflare",
      },
    ],
  },
});
const stand = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    asked.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(body || "{}") });
    const { status, body: out } = answer();
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(out));
  });
});
await new Promise((r) => stand.listen(0, "127.0.0.1", r));

process.env.MONGO_URL ||= "mongodb://127.0.0.1:27017/unused";
process.env.JWT_SECRET = "test-secret-" + "x".repeat(32);
process.env.CLOUDFLARE_TURN_KEY_ID = "key-123";
process.env.CLOUDFLARE_TURN_API_TOKEN = "token-abc";
process.env.CLOUDFLARE_TURN_API = `http://127.0.0.1:${stand.address().port}`;
const { iceServers, relayKind } = await import("../src/services/ice.js");

after(() => stand.close());

test("calls get Cloudflare's relay, without port 53, asked once and shared", async () => {
  assert.equal(relayKind(), "cloudflare");
  const [a, b] = await Promise.all([iceServers("u1"), iceServers("u2")]);
  assert.equal(asked.length, 1, "one request for both");
  assert.equal(asked[0].url, "/v1/turn/keys/key-123/credentials/generate-ice-servers");
  assert.equal(asked[0].auth, "Bearer token-abc");
  assert.equal(asked[0].body.ttl, 86400);
  assert.ok(a[0].urls.some((u) => u.startsWith("stun:stun.l.google.com")), "our STUN first");
  const relay = a.find((s) => s.username);
  assert.deepEqual(relay.urls, ["turn:turn.cloudflare.com:3478?transport=udp", "turns:turn.cloudflare.com:443?transport=tcp"]);
  assert.equal(relay.credential, "secret-from-cloudflare");
  assert.ok(!JSON.stringify(a).includes(":53"));
  assert.deepEqual(a, b);
  await iceServers("u3");
  assert.equal(asked.length, 1, "kept for hours");
});

test("if Cloudflare refuses, calls still start (STUN only) and it's asked again later", async () => {
  // Twelve hours on: the shared credentials are due for renewal.
  const realNow = Date.now;
  Date.now = () => realNow() + 13 * 3600_000;
  answer = () => ({ status: 401, body: { error: "bad token" } });
  const quiet = console.error;
  const logged = [];
  console.error = (...a) => logged.push(a.join(" "));
  try {
    const s = await iceServers("u1");
    assert.equal(asked.length, 2);
    assert.equal(s.length, 1, "STUN only");
    assert.match(logged.join("\n"), /no relay from Cloudflare: Cloudflare answered 401 \(check the TURN key id and API token\)/);
    await iceServers("u1");
    assert.equal(asked.length, 2, "not asked again at once");
    Date.now = () => realNow() + 13 * 3600_000 + 61_000;
    answer = () => ({ status: 201, body: { iceServers: { urls: "turn:turn.cloudflare.com:3478", username: "u", credential: "c" } } });
    const back = await iceServers("u1");
    assert.equal(asked.length, 3, "a minute later it tries again");
    assert.equal(back[1].username, "u", "the older one-object answer works too");
  } finally {
    Date.now = realNow;
    console.error = quiet;
  }
});
