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
    .map((s) => s.trim())
    .filter(Boolean),
  maxUploadBytes: (Number(process.env.MAX_UPLOAD_MB) || 25) * 1024 * 1024,
  uploadDir: process.env.UPLOAD_DIR ? path.resolve(process.env.UPLOAD_DIR) : path.join(root, "uploads"),
  clientDist: path.resolve(root, "../client/dist"),
  cookieName: "cc_session",
});
