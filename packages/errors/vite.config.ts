import { createConsoleViteConfig } from "@shepherdjerred/console-client/vite";

export default createConsoleViteConfig({
  port: 7379,
  strictPort: false,
  apiPort: 7370,
  proxyRoutes: [
    "/api",
    "/trpc",
    "/issues/issue",
    "/healthz",
    "/readyz",
    "/metrics",
  ],
});
