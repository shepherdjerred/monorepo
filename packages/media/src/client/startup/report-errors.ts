/** Imported first, so failures while the other modules load are reported. */
import { initStaticBrowserErrors } from "@shepherdjerred/bugsink-config/browser";
import { recoverFromStalePage } from "@shepherdjerred/bugsink-config/browser-failures";

const CANONICAL_MEDIA_DSN =
  "https://145790dfbb54ec5fb0e4ec8ff4cc65ad@logging.sjer.red/54";

const production = Boolean(import.meta.env["PROD"]);
const release: unknown = import.meta.env["VITE_RELEASE"];
const configuredDsn: unknown = import.meta.env["VITE_ERRORS_DSN"];
const dsn =
  typeof configuredDsn === "string" && configuredDsn.length > 0
    ? configuredDsn
    : CANONICAL_MEDIA_DSN;

initStaticBrowserErrors({
  dsn,
  service: "media",
  hostname: location.hostname,
  allowedHosts: ["media.tailnet-1a49.ts.net", "seerr.sjer.red"],
  production,
  release,
});
if (production) recoverFromStalePage(release);
