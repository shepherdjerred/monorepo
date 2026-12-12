/**
 * Hub's adapter for the Security server module. The module lives in its own
 * package because it owns a PostgreSQL database; this file only proves, with
 * `satisfies`, that the package's object is a Hub `ServerModule`, so the
 * package never has to import alert-dashboard.
 */
import {
  createSecurityFixtureHubServer,
  createSecurityHubServer,
  type SecurityHubServerOptions,
} from "@shepherdjerred/security/hub-server";

import type { ServerModule } from "#server/platform/module";

export function createSecurityServerModule(
  options: SecurityHubServerOptions,
): ServerModule {
  return createSecurityHubServer(options) satisfies ServerModule;
}

/** The seeded in-memory module for `dev:fixture` and the Playwright server. */
export async function createFixtureSecurityServerModule(): Promise<ServerModule> {
  const fixture = await createSecurityFixtureHubServer();
  return fixture satisfies ServerModule;
}
