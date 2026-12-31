import react from "@vitejs/plugin-react";
import { stormBrowserTestConfig } from "@shepherdjerred/storm-theme/testing/browser-config";
import type { ViteUserConfig } from "vitest/config";

const config: ViteUserConfig = {
  ...stormBrowserTestConfig({
    name: "storm-account",
    root: import.meta.dirname,
    include: ["src/**/*.browser.test.{ts,tsx}"],
  }),
  plugins: [react()],
};

export default config;
