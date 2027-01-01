import { createConsoleViteConfig } from "@shepherdjerred/console-client/vite";

export default createConsoleViteConfig({
  port: 7381,
  strictPort: false,
  apiPort: 7380,
  proxyRoutes: [
    "/api",
    "/v8",
    "/cache",
    "/sccache",
    "/healthz",
    "/readyz",
    "/metrics",
  ],
});
