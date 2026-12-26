/** Imported first, so a failure while the other modules load is reported. */
import { initStaticBrowserErrors } from "@shepherdjerred/bugsink-config/browser";
import { recoverFromStalePage } from "@shepherdjerred/bugsink-config/browser-failures";

const release: unknown = import.meta.env["VITE_RELEASE"];
initStaticBrowserErrors({
  dsn: "https://af299d1967744476b01584b14d811556@logging.sjer.red/10",
  service: "tasknotes-web",
  hostname: location.hostname,
  allowedHosts: ["tasknotes.tailnet-1a49.ts.net"],
  production: import.meta.env.PROD,
  release,
});
if (import.meta.env.PROD) recoverFromStalePage(release);
