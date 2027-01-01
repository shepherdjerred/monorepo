import { createConsoleViteConfig } from "@shepherdjerred/console-client/vite";

export default createConsoleViteConfig({
  port: 7487,
  apiPort: 7486,
  proxyRoutes: ["/healthz", "/readyz", "/metrics", "/trpc"],
});
