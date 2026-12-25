import type { RankedRenovateUpdate } from "@shepherdjerred/ops-model/renovate-ranking.ts";

/** One made-up update of `volumeRenovateFacet`. */
export type Seed = {
  readonly name: string;
  readonly packages?: readonly string[];
  readonly source?: string;
  readonly ecosystem?: string;
  readonly from?: string;
  readonly to?: string;
  readonly files?: number;
  /** Days since the release; `null` when the registry gives no date. */
  readonly releasedDaysAgo?: number | null;
  readonly type?: string;
  readonly urgency?: RankedRenovateUpdate["urgency"];
  readonly effort?: RankedRenovateUpdate["effort"];
  readonly blockers?: readonly string[];
  readonly manual?: boolean;
  readonly breaking?: string;
  readonly rationale?: string;
  readonly pull?: readonly [status: "published" | "closed", number: number];
};

/** Situations the live scan has: fixes, waits, charts, bundles and PRs. */
export const CASE_SEEDS: readonly Seed[] = [
  {
    name: "session-store",
    rationale:
      "Fixes known advisories GHSA-aaaa-bbbb-cccc, RUSTSEC-2026-0001. Routine maintenance for a declared dependency.",
    urgency: "high",
    releasedDaysAgo: 21,
  },
  // One Renovate bundle of packages from three repositories.
  {
    name: "json tools",
    packages: ["json-core", "json-binding", "yaml-format"],
    from: "3.3.0",
    to: "3.3.1",
  },
  // Two charts of a shared repository, and a chart beside the image of its name.
  {
    name: "chart-logs",
    source: "example/charts",
    ecosystem: "helm",
    to: "7.8.0",
  },
  {
    name: "chart-traces",
    source: "example/charts",
    ecosystem: "helm",
    to: "2.5.1",
  },
  {
    name: "example/mesh",
    source: "example/mesh",
    ecosystem: "docker",
    to: "1.9.0",
  },
  {
    name: "mesh",
    source: "example/mesh",
    ecosystem: "helm",
    to: "4.2.0",
  },
  // Two packages with one name.
  {
    name: "runtime image",
    packages: ["runtime"],
    source: "example/runtime-images",
    ecosystem: "docker",
  },
  {
    name: "runtime action",
    packages: ["runtime"],
    source: "example/runtime-versions",
    ecosystem: "github-releases",
  },
  // Blocked updates that can only wait, and one whose wait is over.
  {
    name: "relay-client",
    blockers: ["The exact update is still pending upstream checks."],
    releasedDaysAgo: null,
  },
  {
    name: "cluster-os",
    blockers: ["The cluster needs the live upgrade procedure."],
    manual: true,
    releasedDaysAgo: 10,
  },
  {
    name: "waited-out",
    blockers: ["A linked update must land first."],
    releasedDaysAgo: 40,
  },
  // One family with two open pull requests, a closed one and one without.
  ...(
    [
      ["core", ["published", 5170]],
      ["web", ["published", 5171]],
      ["node", ["closed", 5160]],
      ["docs", undefined],
    ] as const
  ).map(([name, pull]): Seed => ({
    name: `@forms/${name}`,
    source: "example/forms",
    releasedDaysAgo: 40,
    ...(pull === undefined ? {} : { pull }),
  })),
];
