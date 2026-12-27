import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5178,
    proxy: {
      "/trpc": "http://127.0.0.1:7495",
      "/api": "http://127.0.0.1:7495",
      "/healthz": "http://127.0.0.1:7495",
    },
  },
  build: {
    outDir: "dist/client",
    emptyOutDir: true,
  },
});
