import { createConsoleViteConfig } from "@shepherdjerred/console-client/vite";

export default createConsoleViteConfig({
  port: 7432,
  apiPort: 7430,
  proxyRoutes: ["/healthz", "/readyz", "/trpc", "/api"],
});
