import { createConsoleViteConfig } from "@shepherdjerred/console-client/vite";

export default createConsoleViteConfig({
  port: 7461,
  apiPort: 7460,
  proxyRoutes: ["/healthz", "/trpc"],
});
