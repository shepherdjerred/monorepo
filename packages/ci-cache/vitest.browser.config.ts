import packageJson from "./package.json" with { type: "json" };
import { browserTestConfig } from "@shepherdjerred/console-ui/testing/browser-config.ts";

export default browserTestConfig(packageJson.name, undefined, [
  "client/**/*.browser.test.{ts,tsx}",
]);
