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
  clientDist: path.resolve(root, "../client/dist"),
  cookieName: "cc_session",
});
