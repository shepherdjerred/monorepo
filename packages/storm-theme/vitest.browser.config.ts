import { stormBrowserTestConfig } from "./testing/browser-config.ts";

export default stormBrowserTestConfig({
  name: "storm-theme",
  root: import.meta.dirname,
  include: ["test/**/*.browser.test.{ts,tsx}"],
});
