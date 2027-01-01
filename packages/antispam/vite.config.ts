import { createConsoleViteConfig } from "@shepherdjerred/console-client/vite";

export default createConsoleViteConfig({
  port: 7471,
  apiPort: 7470,
  proxyRoutes: ["/healthz", "/readyz", "/metrics", "/trpc"],
});
