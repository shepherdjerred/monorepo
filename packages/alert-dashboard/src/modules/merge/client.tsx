import {
  mergeHubClient,
  MergePage as Queue,
  ActivityPage,
} from "@shepherdjerred/merge/hub-client";
import {
  searchText,
  useRouteSearch,
  zodSearch,
} from "@shepherdjerred/console-client";
import { useNavigate } from "@tanstack/react-router";
import { z } from "zod";
import { useHubGraphsEnabled } from "#client/platform/hub-graphs.ts";
import type { ClientModule } from "#client/platform/module.ts";
import { opsFacetResponseSchema } from "#shared/ops-schema";

import { readHubMergeBatchOwners } from "./pr-owners.ts";

const github = opsFacetResponseSchema("github");

export const mergeSearch = zodSearch({
  view: searchText.pipe(z.enum(["map", "timeline"])),
  batch: searchText.pipe(z.string().regex(/^MB-[1-9]\d{0,15}$/u)),
  pr: searchText
    .pipe(z.string().regex(/^[1-9]\d*$/u))
    .transform(Number)
    .pipe(z.int().positive()),
  run: searchText.pipe(z.string().max(64)),
  q: searchText,
  filter: searchText.pipe(z.enum(["all", "attention", "waiting", "finished"])),
});

export function MergeRoutePage() {
  const selection = useRouteSearch(mergeSearch);
  const navigate = useNavigate();
  if (!useHubGraphsEnabled()) return <MergePage />;
  return (
    <ActivityPage
      selection={selection}
      change={(patch) => {
        void navigate({
          to: "/merge",
          search: (previous: Record<string, unknown>) => ({
            ...previous,
            ...patch,
          }),
          replace: true,
          resetScroll: false,
        });
      }}
      parseGithub={(input) => github.parse(input)}
      readOwners={readHubMergeBatchOwners}
    />
  );
}

export function MergePage() {
  return (
    <Queue
      parseGithub={(input) => github.parse(input)}
      readOwners={readHubMergeBatchOwners}
    />
  );
}

export const mergeClientModule: ClientModule = {
  ...mergeHubClient,
  nav: mergeHubClient.nav.map((item) => ({
    ...item,
    group: "Engineering",
    sidebarOrder: 20,
  })),
} satisfies ClientModule;
