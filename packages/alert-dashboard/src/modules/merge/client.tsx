import {
  mergeHubClient,
  MergePage as Queue,
} from "@shepherdjerred/merge/hub-client";
import type { ClientModule } from "#client/platform/module.ts";
import { opsFacetResponseSchema } from "#shared/ops-schema";

const github = opsFacetResponseSchema("github");

export function MergePage() {
  return <Queue parseGithub={(input) => github.parse(input)} />;
}

export const mergeClientModule: ClientModule =
  mergeHubClient satisfies ClientModule;
