import crypto from "node:crypto";
import { env } from "../config/env.js";
import { checkRelay } from "./turn-check.js";

/**
 * Where calls find a way between two devices (WebRTC "ICE servers").
 *
 * STUN tells a device its public address; that's enough on many home and office networks.
 * Phones on mobile data are usually behind networks that don't let two devices reach each
 * other directly; then the call needs a relay (TURN), which passes the call's encrypted packets
 * along without being able to read them. Without one, such calls stay on "Connecting…".
 * One of (see the README, Calls):
 *   CLOUDFLARE_TURN_KEY_ID + CLOUDFLARE_TURN_API_TOKEN: Cloudflare's TURN service; this server
 *     asks it for credentials that last a day and shares them for half that.
 *   TURN_URLS + TURN_USERNAME + TURN_CREDENTIAL: fixed credentials (e.g. Metered).
 *   TURN_URLS + TURN_SECRET: your own coturn with use-auth-secret (a password per person, for hours).
 */

const PASSWORD_HOURS = 6;
const CLOUDFLARE_TTL_S = 24 * 3600;
const CLOUDFLARE_REUSE_MS = 12 * 3600_000; // half their life: a call that starts late still has hours left
const CLOUDFLARE_RETRY_MS = 60_000;

/** Addresses a browser accepts. One bad entry (a typo, a stray quote) makes the phone refuse them all. */
const valid = (u) => /^(stun|turns?):[^\s"'`,]+$/.test(u);
const relayUrls = env.turnUrls.filter(valid);
const stunUrls = env.stunUrls.filter(valid);
for (const u of [...env.turnUrls, ...env.stunUrls].filter((u) => !valid(u)))
  console.warn(`[calls] left out "${u}": not a STUN or TURN address (they start with stun:, turn: or turns:)`);

let cloudflareCache = null; // { servers, until }
let cloudflarePending = null;

const usesCloudflare = () => Boolean(env.cloudflareTurnKeyId && env.cloudflareTurnToken);

/** Port 53 is DNS's: browsers handle TURN there badly, and Cloudflare's docs say to leave it out. */
const usable = (urls) => [].concat(urls || []).filter((u) => typeof u === "string" && !/:53(\?|$)/.test(u));

async function askCloudflare() {
  try {
    const url = `${env.cloudflareTurnApi}/v1/turn/keys/${encodeURIComponent(env.cloudflareTurnKeyId)}/credentials/generate-ice-servers`;
    const r = await fetch(url, {
      method: "POST",
      headers: { authorization: `Bearer ${env.cloudflareTurnToken}`, "content-type": "application/json" },
      body: JSON.stringify({ ttl: CLOUDFLARE_TTL_S }),
      signal: AbortSignal.timeout(6000),
    });
    if (!r.ok) throw new Error(`Cloudflare answered ${r.status}${r.status === 401 || r.status === 403 || r.status === 404 ? " (check the TURN key id and API token)" : ""}`);
    const body = await r.json();
    // generate-ice-servers gives a list; the older generate endpoint gave one object.
    const list = Array.isArray(body.iceServers) ? body.iceServers : [body.iceServers];
    const servers = list
      .filter((s) => s && typeof s === "object")
      .map((s) => ({ ...s, urls: usable(s.urls) }))
      .filter((s) => s.urls.length);
    if (!servers.some((s) => s.username)) throw new Error("Cloudflare sent no TURN credentials");
    cloudflareCache = { servers, until: Date.now() + CLOUDFLARE_REUSE_MS };
    return servers;
  } catch (err) {
    console.error("[calls] no relay from Cloudflare:", err.message);
    cloudflareCache = { servers: null, until: Date.now() + CLOUDFLARE_RETRY_MS }; // STUN only meanwhile
    return null;
  }
}

function cloudflare() {
  if (cloudflareCache && Date.now() < cloudflareCache.until) return Promise.resolve(cloudflareCache.servers);
  cloudflarePending ??= askCloudflare().finally(() => (cloudflarePending = null));
  return cloudflarePending;
}

export async function iceServers(userId) {
  const servers = stunUrls.length ? [{ urls: stunUrls }] : [];
  if (usesCloudflare()) {
    const relay = await cloudflare();
    if (relay) servers.push(...relay);
  } else if (relayUrls.length) {
    if (env.turnSecret) {
      const username = `${Math.floor(Date.now() / 1000) + PASSWORD_HOURS * 3600}:${userId}`;
      const credential = crypto.createHmac("sha1", env.turnSecret).update(username).digest("base64");
      servers.push({ urls: relayUrls, username, credential });
    } else if (env.turnUsername) {
      servers.push({ urls: relayUrls, username: env.turnUsername, credential: env.turnCredential });
    }
  }
  return servers;
}

/** Which relay calls can use: "cloudflare", "turn", or "none" (STUN only). */
export function relayKind() {
  if (usesCloudflare()) return "cloudflare";
  if (relayUrls.length && (env.turnSecret || env.turnUsername)) return "turn";
  return "none";
}

export const relayConfigured = () => relayKind() !== "none";

const CHECK_KEEP_MS = 10 * 60_000;
let checked = null; // { result, at, pending }

/**
 * Whether the relay takes our credentials (see turn-check.js): "ok", "refused", "unreachable",
 * "error", or "none" when no relay is set. Asked at most every ten minutes.
 */
export async function relayCheck() {
  if (relayKind() === "none") return "none";
  if (checked?.result && Date.now() - checked.at < CHECK_KEEP_MS) return checked.result;
  if (!checked?.pending) {
    const pending = (async () => {
      const relay = (await iceServers("relay-check")).find((s) => s.username);
      const result = relay ? await checkRelay(relay) : "refused"; // Cloudflare gave no credentials
      if (result !== "ok") console.warn(`[calls] relay check: ${result}`);
      checked = { result, at: Date.now() };
      return result;
    })();
    checked = { ...checked, pending };
  }
  return checked.pending;
}
