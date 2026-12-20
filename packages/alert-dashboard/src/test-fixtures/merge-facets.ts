import { parseOpsFacets } from "@shepherdjerred/ops-model/facets.ts";
import { githubPullRequestLink } from "@shepherdjerred/ops-model/tool-links.ts";
import { FIXTURE_OPS_FACETS } from "./ops-facets.ts";

// GitHub has landed MB-121. Merge is still verifying its individual commits.
// The queue owns the frozen revisions, the GitHub facet supplies titles.
const github = FIXTURE_OPS_FACETS.github;
if (!github) throw new Error("Missing Hub GitHub fixture");

const stack = [
  {
    number: 2081,
    title: "Store merge queue attempts",
    branch: "merge-attempts",
  },
  {
    number: 2082,
    title: "Verify the full stack in CI",
    branch: "merge-ci",
  },
  {
    number: 2083,
    title: "Show batch progress in Hub",
    branch: "merge-progress",
  },
].map((pr) => ({
  ...pr,
  authorLogin: "shepherdjerred",
  mergedAt: "2026-12-01T11:34:00Z",
  url: githubPullRequestLink(pr.number).url,
}));

export const MERGE_OPS_FACETS = parseOpsFacets({
  ...FIXTURE_OPS_FACETS,
  github: { ...github, merged7d: [...stack, ...github.merged7d] },
});
