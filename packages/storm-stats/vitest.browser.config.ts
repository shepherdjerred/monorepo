import react from "@vitejs/plugin-react";
import { stormBrowserTestConfig } from "@shepherdjerred/storm-theme/testing/browser-config";
import type { ViteUserConfig } from "vitest/config";

const config: ViteUserConfig = {
  ...stormBrowserTestConfig({
    name: "storm-stats",
    root: import.meta.dirname,
    include: ["src/**/*.browser.test.{ts,tsx}"],
  }),
  plugins: [react()],
  // A made-up map picture has no file, so Vite answers its request with
  // index.html and finds the current client's imports there. Without these
  // listed, it prepares them mid-run and reloads the page under the tests.
  optimizeDeps: { include: ["lucide-react", "react-dom/client"] },
};

export default config;
