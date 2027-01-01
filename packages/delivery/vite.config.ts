import { createConsoleViteConfig } from "@shepherdjerred/console-client/vite";

export default createConsoleViteConfig({
  port: 7354,
  apiPort: 7353,
  proxyRoutes: ["/api", "/trpc"],
});
