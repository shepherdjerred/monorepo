import { playwright } from "@vitest/browser-playwright";
import packageJson from "./package.json" with { type: "json" };
import { browserTestConfig } from "@shepherdjerred/console-ui/testing/browser-config.ts";

/**
 * The consoles run on their own fixture servers, so the audit page reads
 * them across origins: Chromium runs with web security and per-site process
 * isolation off, which lets the test read the console's document in its
 * iframe. Only this suite's throwaway headless browser runs this way.
 */
export default browserTestConfig(
  packageJson.name,
  playwright({
    launchOptions: {
      args: [
        "--disable-web-security",
        "--disable-site-isolation-trials",
        "--disable-features=IsolateOrigins,site-per-process",
      ],
    },
  }),
  import.meta.dirname,
  undefined,
  { globalSetup: ["src/global-setup.ts"], testTimeout: 90_000 },
);
