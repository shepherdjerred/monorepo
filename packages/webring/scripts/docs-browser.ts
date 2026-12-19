import "./analytics.ts";
import { initStaticBrowserErrors } from "@shepherdjerred/bugsink-config/browser";

/** Replaced with the build's Turbo hash by `Bun.build` `define` in build-docs.ts. */
declare const turboHash: string;

initStaticBrowserErrors({
  dsn: "https://41fb03e17fb24ceb98a910ad7dea3572@logging.sjer.red/2",
  service: "webring",
  hostname: location.hostname,
  allowedHosts: ["webring.sjer.red"],
  production: true,
  release: turboHash,
});
