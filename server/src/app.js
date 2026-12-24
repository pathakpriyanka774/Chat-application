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
import { serveUpload } from "./services/storage.js";

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", env.trustProxy);

  app.use(
    helmet({
      // Photos are shown by the client, which may be on a sibling domain (chat. / chatapi.).
      crossOriginResourcePolicy: { policy: "same-site" },
      contentSecurityPolicy: {
        directives: {
          // Apple: covers and previews of the music on moments (services/music.js).
          "img-src": ["'self'", "data:", "blob:", "https://*.mzstatic.com"],
          "media-src": ["'self'", "blob:", "https://*.itunes.apple.com", "https://*.apple.com"],
          "connect-src": ["'self'", "ws:", "wss:"],
        },
      },
    })
  );
  if (env.clientOrigins.length) app.use(cors({ origin: env.clientOrigins, credentials: true, maxAge: 7200 }));
  app.use(compression());
  app.use(cookieParser());
  // Notepad pages can be large; everything else is small. Only signed-in users may send them.
  app.use("/api/pads", requireAuth, express.json({ limit: "3200kb" }));
  // A moment carries its key wrapped for each person who'll see it.
  app.use("/api/moments", requireAuth, express.json({ limit: "800kb" }));
  app.use(express.json({ limit: "100kb" }));

  app.use("/api", routes);

  // Uploaded files need a session. Names are random and immutable, so they cache hard.
  app.get("/uploads/:name", requireAuth, serveUpload);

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
