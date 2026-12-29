/** Imported first, so a failure while the other modules load is reported. */
import {
  consolePageRelease,
  initConsoleBrowserErrors,
} from "@shepherdjerred/console-client/error-reporting";

initConsoleBrowserErrors({
  service: "test-engine",
  production: import.meta.env.PROD,
  release: consolePageRelease(import.meta.env.PROD),
  hostname: location.hostname,
});
