import fs from "node:fs";
import path from "node:path";
import compression from "compression";
import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import { env } from "./config/env.js";
import { requireAuth } from "./middleware/auth.js";
import { errorHandler, notFoundHandler } from "./middleware/error.js";
import routes from "./routes/index.js";

const INLINE_PREFIXES = ["image/", "audio/", "video/"];

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          "img-src": ["'self'", "data:", "blob:"],
          "media-src": ["'self'", "blob:"],
          "connect-src": ["'self'", "ws:", "wss:"],
        },
      },
    })
  );
  if (env.clientOrigins.length) app.use(cors({ origin: env.clientOrigins, credentials: true }));
  app.use(compression());
  app.use(express.json({ limit: "100kb" }));
  app.use(cookieParser());

  app.use("/api", routes);

  // Uploaded files need a session. Names are random and immutable, so cache hard.
  app.use(
    "/uploads",
    requireAuth,
    express.static(env.uploadDir, {
      immutable: true,
      maxAge: "365d",
      index: false,
      setHeaders(res, filePath) {
        res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
        const type = String(res.getHeader("Content-Type") || "");
        if (!INLINE_PREFIXES.some((p) => type.startsWith(p))) {
          res.setHeader("Content-Disposition", `attachment; filename="${path.basename(filePath)}"`);
        }
      },
    })
  );

  // In production the API also serves the built React app (same origin = simple cookies, no CORS).
  if (fs.existsSync(env.clientDist)) {
    app.use(express.static(env.clientDist, { index: false, maxAge: "1y", immutable: true }));
    app.get(/^\/(?!api\/|uploads\/|socket\.io\/).*/, (_req, res) => {
      res.setHeader("Cache-Control", "no-cache");
      res.sendFile(path.join(env.clientDist, "index.html"));
    });
  }

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
