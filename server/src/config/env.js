import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function required(name) {
  const value = process.env[name];
  if (!value || value === "change-me") {
    throw new Error(`Missing required environment variable ${name}. See server/.env.example`);
  }
  return value;
}

/** A value as typed into a hosting panel: without surrounding spaces or quotes ("…" or '…'). */
const clean = (v) => {
  const t = String(v ?? "").trim();
  return /^(["'`]).*\1$/s.test(t) ? t.slice(1, -1).trim() : t;
};

const list = (v) =>
  clean(v)
    .split(",")
    .map(clean)
    .filter(Boolean);

const nodeEnv = process.env.NODE_ENV || "development";

export const env = Object.freeze({
  nodeEnv,
  isProd: nodeEnv === "production",
  port: Number(process.env.PORT) || 5000,
  mongoUrl: required("MONGO_URL"),
  jwtSecret: required("JWT_SECRET"),
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || "7d",
  clientOrigins: (process.env.CLIENT_ORIGIN || "")
    .split(",")
    .map((s) => s.trim().replace(/\/+$/, "")) // browsers send origins without a trailing slash
    .filter(Boolean),
  maxUploadBytes: (Number(process.env.MAX_UPLOAD_MB) || 25) * 1024 * 1024,
  // Proxies in front of the app: 1 on Render alone, 2 when Vercel rewrites to Render.
  trustProxy: Number(process.env.TRUST_PROXY ?? 1),
  // Where browsers should open the realtime socket when the app is served from another host.
  // Render sets RENDER_EXTERNAL_URL automatically. Empty = same origin.
  publicUrl: (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || "").replace(/\/$/, ""),
  // Firebase service account key (the JSON, base64 of it, or a path to the file) for push
  // notifications to the Android app. Empty = no push.
  firebaseServiceAccount: process.env.FIREBASE_SERVICE_ACCOUNT || "",
  // The music library for moments: Apple's iTunes Search API (services/music.js). No key needed.
  musicCountry: (clean(process.env.MUSIC_COUNTRY) || "IN").toUpperCase().slice(0, 2),
  itunesApi: (clean(process.env.ITUNES_API) || "https://itunes.apple.com").replace(/\/+$/, ""),
  appleChartsApi: (clean(process.env.APPLE_CHARTS_API) || "https://rss.marketingtools.apple.com").replace(/\/+$/, ""),
  // Calls (services/ice.js). STUN finds each device's public address; a TURN relay helps
  // when two networks won't connect directly (often mobile data). Comma-separated URLs.
  stunUrls: list(process.env.STUN_URLS || "stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302"),
  turnUrls: list(process.env.TURN_URLS),
  turnUsername: clean(process.env.TURN_USERNAME),
  turnCredential: clean(process.env.TURN_CREDENTIAL),
  turnSecret: clean(process.env.TURN_SECRET),
  // Or Cloudflare's TURN service (1,000 GB a month free): a TURN key's id and API token.
  cloudflareTurnKeyId: clean(process.env.CLOUDFLARE_TURN_KEY_ID),
  cloudflareTurnToken: clean(process.env.CLOUDFLARE_TURN_API_TOKEN),
  cloudflareTurnApi: (process.env.CLOUDFLARE_TURN_API || "https://rtc.live.cloudflare.com").replace(/\/+$/, ""),
  clientDist: path.resolve(root, "../client/dist"),
  cookieName: "cc_session",
});
