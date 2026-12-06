import { Gauge } from "prom-client";
import { register } from "./metrics.ts";

// The daily site-health probe sets every gauge for every target in one
// synchronous block, so a scrape never sees a half-updated run. Labels are
// bounded: `site` comes from `config/site-health-targets.ts` and `check` is a
// fixed check name from `shared/site-health/types.ts`.

export const siteHealthCheckOk = new Gauge({
  name: "site_health_check_ok",
  help: "1 when the live site-health check passed on the latest run, 0 when it failed",
  labelNames: ["site", "check"] as const,
  registers: [register],
});

export const siteHealthLastRunTimestamp = new Gauge({
  name: "site_health_last_run_timestamp_seconds",
  help: "Completion time of the last live site-health probe run for the site",
  labelNames: ["site"] as const,
  registers: [register],
});
