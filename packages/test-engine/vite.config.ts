import { createConsoleViteConfig } from "@shepherdjerred/console-client/vite";

export default createConsoleViteConfig({
  port: 7421,
  apiPort: 7420,
  proxyRoutes: ["/api", "/healthz", "/trpc"],
});
