import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  build: { outDir: "dist/client", emptyOutDir: true, sourcemap: true },
  server: {
    host: "127.0.0.1",
    port: 7461,
    strictPort: true,
    proxy: {
      "/healthz": "http://127.0.0.1:7460",
      "/trpc": "http://127.0.0.1:7460",
      "/v1": "http://127.0.0.1:7460",
    },
  },
});
