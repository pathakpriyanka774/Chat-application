import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const api = process.env.VITE_API_TARGET || "http://localhost:5000";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // Same-origin in dev: the session cookie and websocket "just work", no CORS.
    proxy: {
      "/api": api,
      "/uploads": api,
      "/socket.io": { target: api, ws: true },
    },
  },
  build: {
    target: "es2022",
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("emoji-picker-react")) return "emoji";
          if (/node_modules\/(react|react-dom|react-router|scheduler)\//.test(id)) return "react";
          if (id.includes("socket.io-client") || id.includes("engine.io")) return "realtime";
        },
      },
    },
  },
});
