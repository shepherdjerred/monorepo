import { playwright } from "@vitest/browser-playwright";
import packageJson from "./package.json" with { type: "json" };
import { browserTestConfig } from "@shepherdjerred/console-ui/testing/browser-config.ts";

export default {
  ...browserTestConfig(packageJson.name, playwright()),
  resolve: {
    dedupe: ["react", "react-dom", "react-router"],
  },
  optimizeDeps: {
    include: [
      "react",
      "react-dom",
      "react-dom/client",
      "uplot",
      "@shepherdjerred/console-client > @sentry/browser",
    ],
  },
};
