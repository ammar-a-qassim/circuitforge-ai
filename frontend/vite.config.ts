import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Dev server binds to localhost only; /api is proxied to the FastAPI backend.
export default defineConfig({
  plugins: [react()],
  base: "./", // relative asset URLs: the built site can live under any sub-path
  server: {
    host: "127.0.0.1",
    port: 5173,
    // only the frontend and the shared board definitions (schemas/breadboards.v1.json) are served
    fs: { allow: [".", "../schemas"] },
    proxy: {
      "/api": { target: `http://127.0.0.1:${process.env.CF_API_PORT ?? 8000}`, rewrite: (p) => p.replace(/^\/api/, "") },
    },
  },
});
