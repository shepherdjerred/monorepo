import { createConsoleViteConfig } from "@shepherdjerred/console-client/vite";

export default createConsoleViteConfig({
  port: 7352,
  apiPort: 7351,
  proxyRoutes: ["/trpc", "/api", "/attachments", "/avatars"],
});
