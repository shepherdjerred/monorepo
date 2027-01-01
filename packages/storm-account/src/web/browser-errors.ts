import { initStaticBrowserErrors } from "@shepherdjerred/errors-config/browser";
import { ERROR_REPORTING } from "./config.ts";

/** Sends this site's uncaught browser errors to the error tracker. */
export function startBrowserErrors(): void {
  initStaticBrowserErrors({
    ...ERROR_REPORTING,
    service: "storm-account",
    hostname: location.hostname,
    production: import.meta.env.PROD,
    release: import.meta.env["VITE_RELEASE"],
  });
}
