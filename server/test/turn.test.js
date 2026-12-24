/**
 * Relay settings as people type them into a hosting panel (quotes, spaces, a bad entry), and the
 * relay check behind /api/health, against a stand-in TURN server that checks passwords like a real one.
 * Its own file: the settings are read once, when the server's config loads.
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import net from "node:net";
import { after, test } from "node:test";

const REALM = "test.relay";
const NONCE = "nonce-123";
const PASSWORD = "s3cret+/=";
const seen = [];

function attr(type, value) {
  const head = Buffer.alloc(4);
  head.writeUInt16BE(type, 0);
  head.writeUInt16BE(value.length, 2);
  return Buffer.concat([head, value, Buffer.alloc((4 - (value.length % 4)) % 4)]);
}
function reply(req, type, attrs) {
  const body = Buffer.concat(attrs);
  const h = Buffer.alloc(20);
  h.writeUInt16BE(type, 0);
  h.writeUInt16BE(body.length, 2);
  req.copy(h, 4, 4, 20); // magic cookie and transaction id
  return Buffer.concat([h, body]);
}
function attrsOf(msg) {
  const out = {};
  for (let at = 20; at + 4 <= msg.length; ) {
    const t = msg.readUInt16BE(at), len = msg.readUInt16BE(at + 2);
    out[t] = { at, value: msg.subarray(at + 4, at + 4 + len) };
    at += 4 + len + ((4 - (len % 4)) % 4);
  }
  return out;
}
const relay = net.createServer((sock) => {
  let buf = Buffer.alloc(0);
  sock.on("data", (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 20 && buf.length >= 20 + buf.readUInt16BE(2)) {
      const msg = buf.subarray(0, 20 + buf.readUInt16BE(2));
      buf = buf.subarray(msg.length);
      const type = msg.readUInt16BE(0);
      const a = attrsOf(msg);
      seen.push(type);
      if (!a[0x0008]) {
        sock.write(reply(msg, type | 0x0110, [attr(0x0009, Buffer.from([0, 0, 4, 1, ...Buffer.from("Unauthorized")])), attr(0x0014, Buffer.from(REALM)), attr(0x0015, Buffer.from(NONCE))]));
        continue;
      }
      // Check the message integrity as a real relay does (key: MD5 of user:realm:password).
      const user = a[0x0006].value.toString();
      const key = crypto.createHash("md5").update(`${user}:${REALM}:${PASSWORD}`).digest();
      const signed = Buffer.from(msg.subarray(0, a[0x0008].at));
      signed.writeUInt16BE(a[0x0008].at + 24 - 20, 2);
      const good = user === "alice" && crypto.createHmac("sha1", key).update(signed).digest().equals(a[0x0008].value);
      sock.write(good ? reply(msg, type | 0x0100, []) : reply(msg, type | 0x0110, [attr(0x0009, Buffer.from([0, 0, 4, 1]))]));
    }
  });
});
await new Promise((r) => relay.listen(0, "127.0.0.1", r));
const port = relay.address().port;

process.env.MONGO_URL ||= "mongodb://127.0.0.1:27017/unused";
process.env.JWT_SECRET = "test-secret-" + "x".repeat(32);
// As pasted into a panel: the whole list in quotes, spaces, one entry that isn't an address at all.
process.env.TURN_URLS = ` "turn:127.0.0.1:${port}?transport=tcp, 'turn:127.0.0.1:${port}', relay.example.com:3478 " `;
process.env.TURN_USERNAME = ' "alice" ';
process.env.TURN_CREDENTIAL = `'${PASSWORD}'`;
delete process.env.CLOUDFLARE_TURN_KEY_ID;
const warned = [];
const warn = console.warn;
console.warn = (...a) => warned.push(a.join(" "));
const { iceServers, relayCheck, relayKind } = await import("../src/services/ice.js");
const { checkRelay } = await import("../src/services/turn-check.js");
console.warn = warn;

after(() => relay.close());

test("quotes and spaces from a hosting panel are dropped, and an entry that isn't an address is left out", async () => {
  assert.equal(relayKind(), "turn");
  const servers = await iceServers("u1");
  assert.deepEqual(servers.at(-1), {
    urls: [`turn:127.0.0.1:${port}?transport=tcp`, `turn:127.0.0.1:${port}`],
    username: "alice",
    credential: PASSWORD,
  });
  assert.match(warned.join("\n"), /left out "relay\.example\.com:3478": not a STUN or TURN address/);
});

test("the health check asks the relay itself, and says when it refuses the password or can't be reached", async () => {
  assert.equal(await relayCheck(), "ok");
  assert.deepEqual(seen, [0x0003, 0x0003, 0x0004], "asked once, signed in, then gave the address back");
  const n = seen.length;
  assert.equal(await relayCheck(), "ok");
  assert.equal(seen.length, n, "remembered for a while");
  const urls = [`turn:127.0.0.1:${port}`];
  assert.equal(await checkRelay({ urls, username: "alice", credential: "wrong" }), "refused");
  assert.equal(await checkRelay({ urls, username: "bob", credential: PASSWORD }), "refused");
  const closed = net.createServer();
  await new Promise((r) => closed.listen(0, "127.0.0.1", r));
  const dead = closed.address().port;
  await new Promise((r) => closed.close(r));
  assert.equal(await checkRelay({ urls: [`turn:127.0.0.1:${dead}`], username: "alice", credential: PASSWORD }), "unreachable");
  assert.equal(await checkRelay({ urls: ["relay.example.com"], username: "a", credential: "b" }), "error");
});
