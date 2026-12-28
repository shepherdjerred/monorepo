import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  build: { outDir: "dist/client", emptyOutDir: true, sourcemap: true },
  server: {
    host: "127.0.0.1",
    port: 7471,
    strictPort: true,
    proxy: {
      "/healthz": "http://127.0.0.1:7470",
      "/readyz": "http://127.0.0.1:7470",
      "/metrics": "http://127.0.0.1:7470",
      "/trpc": "http://127.0.0.1:7470",
    },
  },
});
