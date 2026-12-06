import path from "node:path";
import react from "@vitejs/plugin-react";
import { browserTestConfig } from "../console-ui/src/testing/browser-config.ts";
import packageJson from "./package.json" with { type: "json" };

const workspaceRoot = import.meta.dirname;

export default {
  ...browserTestConfig(packageJson.name, workspaceRoot),
  plugins: [react()],
  resolve: {
    alias: {
      "#src": path.resolve(workspaceRoot, "src"),
    },
  },
};
