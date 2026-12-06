import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { browserTestConfig } from "../console-ui/src/testing/browser-config.ts";
import packageJson from "./package.json" with { type: "json" };

export default {
  ...browserTestConfig(packageJson.name, import.meta.dirname, [
    "test/**/*.browser.test.{ts,tsx}",
  ]),
  plugins: [react()],
  resolve: {
    alias: {
      "@shepherdjerred/streambot": fileURLToPath(
        new URL("src", import.meta.url),
      ),
    },
  },
};
