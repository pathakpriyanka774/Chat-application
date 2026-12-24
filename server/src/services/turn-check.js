import crypto from "node:crypto";
import net from "node:net";
import tls from "node:tls";

/**
 * Does the relay (TURN) take our username and password? Asks it for a relay address the way a
 * phone does at the start of a call (RFC 8656 "Allocate", over TCP), then gives it straight back.
 * For /api/health, so a wrong password or a server that can't be reached shows without making a call.
 *
 *   "ok"           the relay works with these credentials
 *   "refused"      it answered, but not to this username and password
 *   "unreachable"  no answer from it (wrong address or port, or blocked from here)
 *   "error"        it answered something else
 */

const MAGIC = 0x2112a442;
const ALLOCATE = 0x0003;
const REFRESH = 0x0004;
const SUCCESS = 0x0100;
const ERROR = 0x0110;
const A = { USERNAME: 0x0006, INTEGRITY: 0x0008, ERROR_CODE: 0x0009, LIFETIME: 0x000d, REALM: 0x0014, NONCE: 0x0015, TRANSPORT: 0x0019 };

function attr(type, value) {
  const pad = (4 - (value.length % 4)) % 4;
  const head = Buffer.alloc(4);
  head.writeUInt16BE(type, 0);
  head.writeUInt16BE(value.length, 2);
  return Buffer.concat([head, value, Buffer.alloc(pad)]);
}

function message(type, attrs, key) {
  const id = crypto.randomBytes(12);
  let body = Buffer.concat(attrs);
  const header = (len) => {
    const h = Buffer.alloc(20);
    h.writeUInt16BE(type, 0);
    h.writeUInt16BE(len, 2);
    h.writeUInt32BE(MAGIC, 4);
    id.copy(h, 8);
    return h;
  };
  if (key) {
    // The integrity covers everything before it, with the length already counting it (24 bytes).
    const mac = crypto.createHmac("sha1", key).update(Buffer.concat([header(body.length + 24), body])).digest();
    body = Buffer.concat([body, attr(A.INTEGRITY, mac)]);
  }
  return Buffer.concat([header(body.length), body]);
}

function parse(buf) {
  const type = buf.readUInt16BE(0);
  const attrs = {};
  for (let at = 20; at + 4 <= buf.length; ) {
    const t = buf.readUInt16BE(at);
    const len = buf.readUInt16BE(at + 2);
    attrs[t] ??= buf.subarray(at + 4, at + 4 + len);
    at += 4 + len + ((4 - (len % 4)) % 4);
  }
  const code = attrs[A.ERROR_CODE] ? attrs[A.ERROR_CODE][2] * 100 + attrs[A.ERROR_CODE][3] : 0;
  return { cls: type & 0x0110, code, realm: attrs[A.REALM], nonce: attrs[A.NONCE] };
}

/** One request, one answer, over a stream (TCP framing: STUN messages back to back). */
function exchange(sock, request) {
  return new Promise((resolve, reject) => {
    let got = Buffer.alloc(0);
    const onData = (chunk) => {
      got = Buffer.concat([got, chunk]);
      if (got.length < 20) return;
      const total = 20 + got.readUInt16BE(2);
      if (got.length < total) return;
      sock.off("data", onData);
      resolve(parse(got.subarray(0, total)));
    };
    sock.on("data", onData);
    sock.once("error", reject);
    sock.write(request);
  });
}

/** "turn:host:port?transport=…" → where to connect, or null. */
export function relayAddress(url) {
  const m = /^(turns?):([^:?\s]+|\[[^\]]+\])(?::(\d+))?/.exec(url || "");
  if (!m) return null;
  return { secure: m[1] === "turns", host: m[2].replace(/^\[|\]$/g, ""), port: Number(m[3] || (m[1] === "turns" ? 5349 : 3478)) };
}

export async function checkRelay({ urls, username, credential }, timeoutMs = 6000) {
  // Plain TURN first: it's what most calls use; a "turns:" address only if that's all there is.
  const list = [].concat(urls || []);
  const where = relayAddress(list.find((u) => u.startsWith("turn:")) || list.find((u) => u.startsWith("turns:")));
  if (!where) return "error";
  let sock;
  try {
    sock = await new Promise((resolve, reject) => {
      const s = where.secure ? tls.connect({ host: where.host, port: where.port, servername: where.host }) : net.connect({ host: where.host, port: where.port });
      s.setTimeout(timeoutMs, () => s.destroy(new Error("timeout")));
      s.once(where.secure ? "secureConnect" : "connect", () => resolve(s));
      s.once("error", reject);
    });
  } catch {
    return "unreachable";
  }
  try {
    const transport = attr(A.TRANSPORT, Buffer.from([17, 0, 0, 0])); // relay over UDP, as calls do
    const first = await exchange(sock, message(ALLOCATE, [transport]));
    if (first.cls === SUCCESS) return "ok"; // a relay that asks for no password
    if (first.code !== 401 || !first.realm || !first.nonce) return "error";
    const key = crypto.createHash("md5").update(`${username}:${first.realm.toString()}:${credential}`).digest();
    const auth = [attr(A.USERNAME, Buffer.from(String(username))), attr(A.REALM, first.realm), attr(A.NONCE, first.nonce)];
    const second = await exchange(sock, message(ALLOCATE, [transport, ...auth], key));
    if (second.cls === SUCCESS) {
      // Give the relay address back at once (lifetime 0).
      const lifetime = Buffer.alloc(4);
      await exchange(sock, message(REFRESH, [attr(A.LIFETIME, lifetime), ...auth], key)).catch(() => {});
      return "ok";
    }
    if (second.cls === ERROR && (second.code === 401 || second.code === 431 || second.code === 441)) return "refused";
    return "error";
  } catch (err) {
    return err?.message === "timeout" ? "unreachable" : "error";
  } finally {
    sock.destroy();
  }
}
