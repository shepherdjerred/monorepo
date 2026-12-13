import "../analytics.js";
import { initStaticBrowserErrors } from "@shepherdjerred/bugsink-config/browser";

initStaticBrowserErrors({
  dsn: "https://41fb03e17fb24ceb98a910ad7dea3572@logging.sjer.red/2",
  service: "webring",
  hostname: location.hostname,
  allowedHosts: ["webring.sjer.red"],
  production: true,
  release: process.env.TURBO_HASH,
});
