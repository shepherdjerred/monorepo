/**
 * Hub's adapter for the Security client module: the package exports a
 * structurally compatible object and `satisfies` checks it against Hub's
 * `ClientModule` contract here, where that contract is visible.
 */
import { securityHubClient } from "@shepherdjerred/security/hub-client";

import type { ClientModule } from "#client/platform/module.ts";

export const securityClientModule: ClientModule =
  securityHubClient satisfies ClientModule;
