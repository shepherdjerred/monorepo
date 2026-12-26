import type { BunOptions } from "@sentry/bun";
import { reportingOptionsFromEnv } from "@shepherdjerred/bugsink-config/server";

export function createBrainErrorOptions(environment: string): BunOptions {
  return reportingOptionsFromEnv(Bun.env, environment);
}
