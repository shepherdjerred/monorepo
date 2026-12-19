import { initStaticBrowserErrors } from "@shepherdjerred/bugsink-config/browser";

// Replaced at bundle time by the `define` option in build.ts.
declare const TURBO_HASH: string;

initStaticBrowserErrors({
  dsn: "https://a1a635c3208a45a3bd8c431543a31223@logging.sjer.red/16",
  service: "glitter-boys-ppl",
  hostname: location.hostname,
  allowedHosts: ["ppl.glitter-boys.com"],
  production: true,
  release: TURBO_HASH,
});
