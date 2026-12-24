import { defineArchitecture } from "@shepherdjerred/architecture";

/**
 * No layer boundaries; `check-architecture` enforces `no-circular` across the
 * package's TypeScript as one graph, since the tools boot servers through the
 * e2e harness. The plugin and client are Java.
 */
export default defineArchitecture({
  sourceRoots: [
    "playtests",
    "promotion",
    "scripts",
    "server",
    "tests",
    "tools",
  ],
});
