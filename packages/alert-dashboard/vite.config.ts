import { createConsoleViteConfig } from "@shepherdjerred/console-client/vite";
import { loadEnv } from "vite";

const env = loadEnv("development", ".", "");
const port = Number(env["PORT"] ?? "7342");
const apiPort = Number(
  env["API_PORT"] ?? (env["PORT"] === undefined ? "7341" : String(port + 1)),
);

export default createConsoleViteConfig({
  port,
  apiPort,
  proxyRoutes: ["/trpc", "/api"],
  // Embedded pages share Hub's BrowserRouter and must use the same context.
  dedupe: ["react-router"],
});
