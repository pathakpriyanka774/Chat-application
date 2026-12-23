import crypto from "node:crypto";
import { env } from "../config/env.js";

/**
 * Where calls find a way between two devices (WebRTC "ICE servers").
 *
 * STUN tells a device its public address; that's enough on most home and office networks.
 * Phones on mobile data are often behind networks that need a relay (TURN), which passes
 * the call's encrypted packets along without being able to read them. Set one with:
 *   TURN_URLS=turn:turn.example.com:3478,turns:turn.example.com:5349
 *   and either TURN_USERNAME + TURN_CREDENTIAL (fixed, e.g. from Metered's dashboard)
 *   or TURN_SECRET (coturn's use-auth-secret: each person gets a password for a few hours).
 */

const PASSWORD_HOURS = 6;

export function iceServers(userId) {
  const servers = [{ urls: env.stunUrls }];
  if (env.turnUrls.length) {
    if (env.turnSecret) {
      const username = `${Math.floor(Date.now() / 1000) + PASSWORD_HOURS * 3600}:${userId}`;
      const credential = crypto.createHmac("sha1", env.turnSecret).update(username).digest("base64");
      servers.push({ urls: env.turnUrls, username, credential });
    } else if (env.turnUsername) {
      servers.push({ urls: env.turnUrls, username: env.turnUsername, credential: env.turnCredential });
    }
  }
  return servers;
}

export const relayConfigured = () => env.turnUrls.length > 0 && Boolean(env.turnSecret || env.turnUsername);
