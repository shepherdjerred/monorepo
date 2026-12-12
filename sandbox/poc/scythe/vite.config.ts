import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig(({ mode }) => {
  const isStandalone = mode === "standalone";
  return {
    plugins: [react()],
    base: isStandalone ? "./" : "/",
    build: {
      outDir: isStandalone ? "dist/standalone" : "dist/client",
      emptyOutDir: true,
      sourcemap: !isStandalone,
    },
    server: {
      host: "127.0.0.1",
      port: 7451,
      strictPort: true,
      allowedHosts: true,
      proxy: {
        "/healthz": "http://127.0.0.1:7450",
        "/trpc": "http://127.0.0.1:7450",
        "/api": "http://127.0.0.1:7450",
      },
    },
  };
});
