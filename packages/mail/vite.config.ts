import { createConsoleViteConfig } from "@shepherdjerred/console-client/vite";

export default createConsoleViteConfig({
  port: 7373,
  apiPort: 7370,
  proxyRoutes: ["/healthz", "/readyz", "/metrics", "/api", "/trpc"],
});
