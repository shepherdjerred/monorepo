import tailwindcss from "@tailwindcss/vite";
import { playwright } from "@vitest/browser-playwright";
import { scoutAssetsPlugin } from "@scout-for-lol/design-system/build";
import { scoutBrowserTestConfig } from "@scout-for-lol/design-system/storybook/browser-config";
import packageJson from "./package.json" with { type: "json" };

export default scoutBrowserTestConfig({
  packageName: packageJson.name,
  plugins: [tailwindcss(), scoutAssetsPlugin()],
  provider: playwright({
    launchOptions: {
      args: ["--disable-dev-shm-usage"],
    },
  }),
});
