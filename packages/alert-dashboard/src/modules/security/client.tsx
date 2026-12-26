/**
 * Hub's adapter for the Security client module: the package exports a
 * structurally compatible object and `satisfies` checks it against Hub's
 * `ClientModule` contract here, where that contract is visible.
 */
import { securityHubClient } from "@shepherdjerred/security/hub-client";

import type { ClientModule } from "#client/platform/module.ts";

export const securityClientModule: ClientModule = {
  ...securityHubClient,
  nav: securityHubClient.nav.map((item) =>
    item.path === ""
      ? {
          ...item,
          label: "Security",
          group: "Security & Storm",
          sidebarOrder: 10,
        }
      : {
          ...item,
          group: "Security & Storm",
          sidebar: false,
        },
  ),
} satisfies ClientModule;
