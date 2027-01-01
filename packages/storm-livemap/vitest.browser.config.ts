import { browserTestConfig } from "@shepherdjerred/console-ui/testing/browser-config.ts";
import react from "@vitejs/plugin-react";
import { playwright } from "@vitest/browser-playwright";
import packageJson from "./package.json" with { type: "json" };

export default {
  ...browserTestConfig(packageJson.name, playwright(), import.meta.dirname),
  plugins: [react()],
};
