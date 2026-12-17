import { Counter, Gauge } from "prom-client";
import { register } from "./metrics.ts";

// Glitter context refresh metrics. The Discord capture metrics live in
// ./metrics-discord-archive.ts; import each set from its own module.

export const glitterContextRefreshRunsTotal = new Counter({
  name: "glitter_context_refresh_runs_total",
  help: "Weekly verified Glitter context refresh runs by outcome",
  labelNames: ["outcome"] as const,
  registers: [register],
});

export const glitterContextRefreshPeople = new Gauge({
  name: "glitter_context_refresh_people",
  help: "People eligible for or refreshed by the latest Glitter context run",
  labelNames: ["state"] as const,
  registers: [register],
});

export const glitterContextRefreshRelationshipProposals = new Gauge({
  name: "glitter_context_refresh_relationship_proposals",
  help: "Evidence-backed relationship updates in the latest Glitter context run",
  registers: [register],
});
