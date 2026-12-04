import { playwright } from "@vitest/browser-playwright";
import packageJson from "./package.json" with { type: "json" };
import { browserTestConfig } from "@shepherdjerred/console-ui/testing/browser-config.ts";

export default browserTestConfig(packageJson.name, playwright(), undefined, {
  include: ["client/**/*.browser.test.{ts,tsx}"],
});
