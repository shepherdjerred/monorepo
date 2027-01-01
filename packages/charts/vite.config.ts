import { createConsoleViteConfig } from "@shepherdjerred/console-client/vite";

export default createConsoleViteConfig({
  port: 7371,
  apiPort: 7370,
  proxyRoutes: [
    "/api",
    "/charts",
    "/index.yaml",
    "/healthz",
    "/readyz",
    "/metrics",
  ],
});
