import {
  createMergeHubServer,
  type MergeServerOptions,
} from "@shepherdjerred/merge/hub-server";
import type { ServerModule } from "#server/platform/module";

export function createMergeServerModule(
  options: MergeServerOptions,
): ServerModule {
  return createMergeHubServer(options) satisfies ServerModule;
}
