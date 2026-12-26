/** Imported first, so a failure while the other modules load is reported. */
import { initConsoleBrowserErrors } from "@shepherdjerred/console-client/error-reporting";

initConsoleBrowserErrors({
  service: "test-engine",
  production: import.meta.env.PROD,
  release: import.meta.env["VITE_RELEASE"],
  hostname: location.hostname,
});
