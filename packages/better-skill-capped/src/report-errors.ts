/** Imported first, so a failure while the other modules load is reported. */
import { initStaticBrowserErrors } from "@shepherdjerred/bugsink-config/browser";

// The deploy entry sets no VITE_BUGSINK_RELEASE yet, so the release is
// undefined until it does.
initStaticBrowserErrors({
  dsn: "https://34fcb766ca0f49499b001635c5cc5cb2@bugsink.sjer.red/3",
  service: "better-skill-capped",
  hostname: location.hostname,
  allowedHosts: ["better-skill-capped.com"],
  production: import.meta.env.PROD,
  release: import.meta.env.VITE_BUGSINK_RELEASE,
});
