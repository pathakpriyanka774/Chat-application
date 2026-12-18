import jwt from "jsonwebtoken";
import { env } from "../config/env.js";
import { unauthorized } from "../utils/http.js";

const COOKIE_MAX_AGE = 7 * 24 * 60 * 60 * 1000;

export function signToken(userId) {
  return jwt.sign({ sub: String(userId) }, env.jwtSecret, { expiresIn: env.jwtExpiresIn });
}

const SOCKET_AUDIENCE = "socket";

/** Verify a session token. Tokens issued for another purpose (e.g. socket tickets) are rejected. */
export function verifyToken(token) {
  try {
    const payload = jwt.verify(token, env.jwtSecret);
    return payload && !payload.aud ? payload.sub || null : null;
  } catch {
    return null;
  }
}

/**
 * A two-minute ticket that only opens a realtime socket. It lets the browser connect
 * straight to the API host when the app itself is served from another domain
 * (Vercel → Render), where the session cookie isn't sent.
 */
export const signSocketTicket = (userId) =>
  jwt.sign({ sub: String(userId) }, env.jwtSecret, { expiresIn: "2m", audience: SOCKET_AUDIENCE });

export function verifySocketTicket(token) {
  try {
    return jwt.verify(token, env.jwtSecret, { audience: SOCKET_AUDIENCE })?.sub || null;
  } catch {
    return null;
  }
}

/**
 * Session lives in an httpOnly cookie, so JavaScript (and any XSS) can't read it.
 * SameSite=Lax blocks it on cross-site POST/PUT/DELETE, which covers CSRF for this JSON API.
 */
export function setSessionCookie(res, userId) {
  res.cookie(env.cookieName, signToken(userId), {
    httpOnly: true,
    sameSite: "lax",
    secure: env.isProd,
    maxAge: COOKIE_MAX_AGE,
    path: "/",
  });
}

export function clearSessionCookie(res) {
  res.clearCookie(env.cookieName, { httpOnly: true, sameSite: "lax", secure: env.isProd, path: "/" });
}

/** Read the token from the session cookie, or a Bearer header for non-browser clients. */
export function tokenFromRequest(req) {
  const cookieToken = req.cookies?.[env.cookieName];
  if (cookieToken) return cookieToken;
  const header = req.headers.authorization || "";
  return header.startsWith("Bearer ") ? header.slice(7) : null;
}

export function requireAuth(req, _res, next) {
  const userId = verifyToken(tokenFromRequest(req));
  if (!userId) return next(unauthorized());
  req.userId = userId;
  next();
}
