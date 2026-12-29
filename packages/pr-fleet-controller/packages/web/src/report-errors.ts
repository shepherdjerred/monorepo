/** Imported first, so a failure while the other modules load is reported. */
import { initStaticBrowserErrors } from "@shepherdjerred/bugsink-config/browser";
import { recoverFromStalePage } from "@shepherdjerred/bugsink-config/browser-failures";

export const PR_FLEET_WEB_CANONICAL_DSN =
  "https://2a8abe289fff4fe183bb9c642f9f12fd@logging.sjer.red/40";

const PR_FLEET_WEB_ALLOWED_HOSTS = ["127.0.0.1", "localhost"] as const;

export function initFleetWebErrors(options: {
  readonly dsn?: string | undefined;
  readonly hostname: string;
  readonly production: boolean;
  readonly release: unknown;
}): void {
  if (options.production) {
    recoverFromStalePage(options.release);
  }
  initStaticBrowserErrors({
    dsn:
      options.dsn !== undefined && options.dsn.trim() !== ""
        ? options.dsn.trim()
        : PR_FLEET_WEB_CANONICAL_DSN,
    service: "pr-fleet-web",
    hostname: options.hostname,
    allowedHosts: PR_FLEET_WEB_ALLOWED_HOSTS,
    production: options.production,
    release: options.release,
  });
}

if (typeof location !== "undefined") {
  initFleetWebErrors({
    dsn:
      typeof import.meta.env["VITE_ERRORS_DSN"] === "string"
        ? import.meta.env["VITE_ERRORS_DSN"]
        : undefined,
    hostname: location.hostname,
    production: import.meta.env.PROD,
    release: import.meta.env["VITE_RELEASE"],
  });
}
