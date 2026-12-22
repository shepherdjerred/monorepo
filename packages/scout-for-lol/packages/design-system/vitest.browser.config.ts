import { playwright } from "@vitest/browser-playwright";
import packageJson from "./package.json" with { type: "json" };
import { scoutAssetsPlugin } from "./src/build/index.ts";
import { scoutBrowserTestConfig } from "./src/storybook/browser-config.ts";

export default scoutBrowserTestConfig({
  packageName: packageJson.name,
  plugins: [scoutAssetsPlugin()],
  provider: playwright({
    launchOptions: {
      args: ["--disable-dev-shm-usage"],
    },
  }),
});
