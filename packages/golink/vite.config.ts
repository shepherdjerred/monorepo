import { createConsoleViteConfig } from "@shepherdjerred/console-client/vite";

export default createConsoleViteConfig({
  port: 7359,
  strictPort: false,
  apiPort: 7352,
  proxyRoutes: ["/api", "/trpc", "/.export", "/healthz", "/readyz", "/metrics"],
});
