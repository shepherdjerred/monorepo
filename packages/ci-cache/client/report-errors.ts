/** Imported first, so a failure while the other modules load is reported. */
import { initConsoleBrowserErrors } from "@shepherdjerred/console-client/error-reporting";

const release = document.querySelector<HTMLMetaElement>(
  'meta[name="ci-cache-release"]',
)?.content;
if (
  import.meta.env.PROD &&
  (release === undefined ||
    release === "" ||
    release === "__CI_CACHE_RELEASE__")
) {
  throw new Error("Missing CI cache release");
}

initConsoleBrowserErrors({
  service: "ci-cache",
  production: import.meta.env.PROD,
  release,
  hostname: location.hostname,
});
