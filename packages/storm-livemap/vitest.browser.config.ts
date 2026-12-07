import path from "node:path";
import { browserTestConfig } from "@shepherdjerred/console-ui/testing/browser-config.ts";
import react from "@vitejs/plugin-react";
import { playwright } from "@vitest/browser-playwright";
import packageJson from "./package.json" with { type: "json" };

const workspaceRoot = import.meta.dirname;

export default {
  ...browserTestConfig(packageJson.name, playwright(), workspaceRoot),
  plugins: [react()],
  resolve: {
    alias: {
      "#src": path.resolve(workspaceRoot, "src"),
    },
  },
};
