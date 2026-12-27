/** Imported first, so a failure while the other modules load is reported. */
import { initConsoleBrowserErrors } from "@shepherdjerred/console-client/error-reporting";

initConsoleBrowserErrors({
  service: "experiments",
  production: import.meta.env.PROD,
  release: import.meta.env["VITE_RELEASE"],
  hostname: location.hostname,
});
