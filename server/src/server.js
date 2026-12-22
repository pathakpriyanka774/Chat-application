import http from "node:http";
import { createApp } from "./app.js";
import { connectDB, disconnectDB } from "./config/db.js";
import { env } from "./config/env.js";
import { ensureOrganizationIndexes } from "./services/organizations.js";
import { startMomentSweeper } from "./services/moments.js";
import { pushStatus } from "./services/push.js";
import { initSocket } from "./socket/index.js";

async function main() {
  await connectDB();
  await ensureOrganizationIndexes();
  const server = http.createServer(createApp());
  const io = initSocket(server);

  server.listen(env.port, () => console.log(`[http] ChitChat API listening on http://localhost:${env.port}`));
  pushStatus(); // logs whether push notifications work, at once rather than at the first message
  startMomentSweeper(); // moments are deleted, with their files, once they're a day old

  let stopping = false;
  const shutdown = async (signal) => {
    if (stopping) return;
    stopping = true;
    console.log(`[app] ${signal} received, shutting down`);
    setTimeout(() => process.exit(1), 5000).unref(); // don't hang on stuck connections
    await new Promise((resolve) => io.close(() => resolve())); // also closes the HTTP server
    await disconnectDB();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error("[app] failed to start", err);
  process.exit(1);
});
