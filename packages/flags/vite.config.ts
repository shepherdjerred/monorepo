import { createConsoleViteConfig } from "@shepherdjerred/console-client/vite";

export default createConsoleViteConfig({
  port: 7361,
  apiPort: 7360,
  proxyRoutes: ["/healthz", "/v1", "/trpc"],
});
