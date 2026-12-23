import {
  mergeHubClient,
  MergePage as Queue,
} from "@shepherdjerred/merge/hub-client";
import type { ClientModule } from "#client/platform/module.ts";
import { opsFacetResponseSchema } from "#shared/ops-schema";

import { readHubMergeBatchOwners } from "./pr-owners.ts";

const github = opsFacetResponseSchema("github");

export function MergePage() {
  return (
    <Queue
      parseGithub={(input) => github.parse(input)}
      readOwners={readHubMergeBatchOwners}
    />
  );
}

export const mergeClientModule: ClientModule =
  mergeHubClient satisfies ClientModule;
