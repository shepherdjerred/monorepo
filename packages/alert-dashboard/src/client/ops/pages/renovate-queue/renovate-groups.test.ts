import { Temporal } from "@js-temporal/polyfill";
import type {
  RankedRenovateUpdate,
  RenovateRankedQueue,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { describe, expect, it } from "vitest";

import { FIXTURE_OPS_FACETS } from "#test-fixtures/ops-facets";
import {
  LONG_UPDATE_NAME,
  volumeRenovateFacet,
} from "#test-fixtures/renovate-volume";

import {
  groupBake,
  groupPullRequests,
  groupVersion,
  leadPullRequest,
  rowSearchText,
  sortGroups,
} from "./renovate-group-facts.ts";
import {
  fixedAdvisories,
  inTab,
  type QueueTab,
} from "./renovate-group-state.ts";
import {
  groupUpdates,
  groupUrgency,
  visibleGroups,
  type VisibleGroup,
} from "./renovate-groups.ts";
import { buildRankedRows } from "#client/ops/pages/renovate-ranking-rows.ts";

const NOW = Temporal.Instant.from("2026-11-26T12:00:00Z").epochMilliseconds;

function volume(edit: (queue: RenovateRankedQueue) => RenovateRankedQueue) {
  const base = FIXTURE_OPS_FACETS.renovate;
  if (base === undefined) throw new Error("Missing Renovate fixture");
  const facet = volumeRenovateFacet(base, NOW);
  if (facet.ranking === undefined) throw new Error("Missing ranking");
  const rows = buildRankedRows(
    edit(facet.ranking),
    facet.enrichmentByCandidate,
    false,
    NOW,
  );
  return { rows, groups: groupUpdates(rows), facet };
}

const same = (queue: RenovateRankedQueue): RenovateRankedQueue => queue;

function everyGroup(edit = same): VisibleGroup[] {
  return visibleGroups(volume(edit).groups, () => true);
}

function named(groups: readonly VisibleGroup[], name: string): VisibleGroup {
  const group = groups.find((candidate) => candidate.name === name);
  if (group === undefined) throw new Error(`No group named ${name}`);
  return group;
}

/** The queue with only the named updates, each changed by `edit`. */
function keep(
  names: readonly string[],
  edit: (update: RankedRenovateUpdate) => RankedRenovateUpdate = (update) =>
    update,
) {
  return (queue: RenovateRankedQueue): RenovateRankedQueue => ({
    ...queue,
    snapshot: {
      ...queue.snapshot,
      candidates: queue.snapshot.candidates
        .filter(({ name }) => names.includes(name))
        .map((update) => edit(update)),
    },
  });
}

const facts = (edit: typeof same) =>
  everyGroup(edit).map((group) => ({
    id: group.id,
    name: group.name,
    version: groupVersion(group),
    rows: group.rows.map((row) => row.group.id),
  }));

/** The scan with its updates, and the targets of each, in another order. */
const ordered =
  (order: <T>(all: readonly T[]) => T[]) =>
  (queue: RenovateRankedQueue): RenovateRankedQueue => ({
    ...queue,
    snapshot: {
      ...queue.snapshot,
      candidates: order(queue.snapshot.candidates).map((update) => ({
        ...update,
        targets: order(update.targets),
      })),
    },
  });

const idsFor = (rationale: string): string[] => {
  const [group] = everyGroup(
    keep(["schema-kit"], (update) => ({ ...update, rationale })),
  );
  return group?.rows.flatMap((row) => fixedAdvisories(row)?.ids ?? []) ?? [];
};

/** A ready bundle and a later major that bakes; `name` fixes an advisory. */
const fixIn = (name: string) => (queue: RenovateRankedQueue) =>
  keep(["routing monorepo", "app-router v9"], (update) =>
    update.name === name
      ? { ...update, rationale: "Fixes known advisories GO-2026-4321." }
      : update,
  )(queue);

describe("grouping a full-size scan", () => {
  it("puts every update in exactly one group", () => {
    const { rows, groups, facet } = volume(same);
    const candidates = facet.ranking?.snapshot.candidates ?? [];
    expect(candidates).toHaveLength(313);
    expect(candidates.flatMap(({ targets }) => targets).length).toBeGreaterThan(
      700,
    );
    const grouped = groups.flatMap((group) =>
      group.rows.map((row) => row.group.id),
    );
    expect(grouped).toHaveLength(rows.length);
    expect(new Set(grouped).size).toBe(rows.length);
    expect(new Set(groups.map(({ id }) => id)).size).toBe(groups.length);
    expect(groups.length).toBeLessThan(rows.length);
  });

  it("joins bulletins, one repository's packages and one Renovate bundle", () => {
    const groups = everyGroup();
    expect(named(groups, "Forum security announcement").rows).toHaveLength(10);
    expect(named(groups, "@telemetry/*").rows).toHaveLength(7);
    // The bundle's three packages, with the later major beside its own.
    expect(named(groups, "example/app-router").rows).toHaveLength(3);
    // 137 files are one update, not 137.
    expect(named(groups, "schema-kit").rows).toHaveLength(1);
    expect(named(groups, LONG_UPDATE_NAME).rows).toHaveLength(1);
  });

  it("joins a Renovate bundle whose packages come from different sources", () => {
    const bundle = named(everyGroup(), "json-core + 2 related");
    expect(bundle.repository).toBeUndefined();
    expect(bundle.rows.map(({ group }) => group.name).toSorted()).toEqual([
      "json-binding",
      "json-core",
      "yaml-format",
    ]);
  });

  it("keeps charts of a shared repository apart, but a chart with its image", () => {
    const groups = everyGroup();
    expect(named(groups, "chart-logs").rows).toHaveLength(1);
    expect(named(groups, "chart-traces").rows).toHaveLength(1);
    expect(named(groups, "example/mesh").rows).toHaveLength(2);
  });

  it.each([
    // One release under two names; one name at two spellings of a version.
    ["tailscale-operator", "1.106.6", "tailscale/tailscale", "v1.106.6"],
    ["seaweedfs", "4.59.0", "chrislusf/seaweedfs", "4.59"],
  ])("joins the only chart %s of a repository to its image", (...names) => {
    const [chart, chartVersion, image, imageVersion] = names;
    const groups = everyGroup(
      keep(["example/mesh", "mesh"], (update) => ({
        ...update,
        targets: update.targets.map((target) =>
          target.datasource === "docker"
            ? { ...target, packageName: image, targetVersion: imageVersion }
            : { ...target, packageName: chart, targetVersion: chartVersion },
        ),
      })),
    );
    expect(groups.map(({ rows }) => rows.length)).toEqual([2]);
  });

  it("does not join two charts of a repository at one version", () => {
    const groups = everyGroup(
      keep(["chart-logs", "chart-traces"], (update) => ({
        ...update,
        targets: update.targets.map((target) => ({
          ...target,
          targetVersion: "3.0.0",
        })),
      })),
    );
    expect(groups.map(({ rows }) => rows.length)).toEqual([1, 1]);
  });

  it("does not join a chart to an image with another name", () => {
    const groups = everyGroup((queue) =>
      keep(["example/mesh", "mesh"], (update) => ({
        ...update,
        targets: update.targets.map((target) => ({
          ...target,
          packageName:
            target.datasource === "docker"
              ? "example/mesh-proxy"
              : target.packageName,
        })),
      }))(queue),
    );
    expect(groups.map(({ name }) => name).toSorted()).toEqual([
      "example/mesh-proxy",
      "mesh",
    ]);
  });

  it("joins DefinitelyTyped packages only when Renovate bundles them", () => {
    const typed: Readonly<Record<string, readonly [string, string][]>> = {
      "library-000": [["@types/react", "19.2.7"]],
      "library-005": [["@types/pg", "19.2.7"]],
      "library-010": [
        ["@types/bun", "1.4.2"],
        ["bun", "1.4.2"],
      ],
    };
    const groups = everyGroup(
      keep(Object.keys(typed), (update) => ({
        ...update,
        targets: (typed[update.name] ?? []).flatMap(([packageName, to]) =>
          update.targets.slice(0, 1).map((target) => ({
            ...target,
            packageName,
            targetVersion: to,
            sourceUrl: packageName.startsWith("@types/")
              ? "https://github.com/DefinitelyTyped/DefinitelyTyped"
              : "https://github.com/oven-sh/bun",
          })),
        ),
      })),
    );
    expect(
      groups
        .map(({ rows }) => rows.map(({ group }) => group.name).toSorted())
        .toSorted((left, right) => left.length - right.length)
        .map((names) => names.join(" ")),
    ).toEqual(
      expect.arrayContaining(["@types/pg", "@types/react", "@types/bun bun"]),
    );
    expect(groups).toHaveLength(3);
    // Elsewhere, one version of one repository is still one release.
    expect(everyGroup(keep(["library-000", "library-001"]))).toHaveLength(1);
  });

  it("gives the same groups and leads whatever order the scan lists", () => {
    const listed = facts(same);
    expect(facts(ordered((all) => all.toReversed()))).toEqual(listed);
    expect(
      facts(
        ordered((all) => [
          ...all.filter((_, index) => index % 2 === 1),
          ...all.filter((_, index) => index % 2 === 0),
        ]),
      ),
    ).toEqual(listed);
  });

  it("does not join two releases that only share a repository", () => {
    const names = everyGroup((queue) =>
      keep(["library-000", "library-001"], (update) => ({
        ...update,
        targets: update.targets.map((target) => ({
          ...target,
          targetVersion:
            update.name === "library-000" ? "1.9.0" : target.targetVersion,
        })),
      }))(queue),
    ).map(({ name }) => name);
    expect(names.toSorted()).toEqual(["library-000", "library-001"]);
  });

  it("tells groups with one name apart", () => {
    const names = everyGroup().map(({ name }) => name);
    expect(names).toContain("runtime (example/runtime-images)");
    expect(names).toContain("runtime (example/runtime-versions)");
    expect(new Set(names).size).toBe(names.length);
  });

  it("orders fixes first, then security, breaking, action, ready, baking", () => {
    const [first, ...rest] = everyGroup();
    expect(first).toMatchObject({
      name: "session-store",
      fix: { version: undefined },
      state: { label: "Baking" },
    });
    const ranks = rest.map(({ state }) => state.rank);
    expect(ranks).toEqual(ranks.toSorted((left, right) => left - right));
    expect(rest.map(({ state }) => state.label).slice(0, 2)).toEqual([
      "Security",
      "Breaking",
    ]);
    expect(rest.some(({ fix }) => fix !== undefined)).toBe(false);
  });
});

describe("known advisories", () => {
  it("accepts the ids of any database the scan lists", () => {
    expect(
      idsFor(
        "Fixes known advisories GO-2026-4321, PYSEC-2026-17, MAL-2026-1001, GHSA-aaaa-bbbb-cccc. Routine maintenance.",
      ),
    ).toEqual([
      "GO-2026-4321",
      "PYSEC-2026-17",
      "MAL-2026-1001",
      "GHSA-aaaa-bbbb-cccc",
    ]);
    expect(idsFor("Fixes known advisories GO-2026-4321.")).toEqual([
      "GO-2026-4321",
    ]);
  });

  it("names a newer version with a fix the ready one lacks", () => {
    const [group] = everyGroup(fixIn("app-router v9"));
    expect(group).toMatchObject({
      state: { label: "Ready" },
      fix: { ids: ["GO-2026-4321"], version: "9.0.0" },
    });
    expect(group?.rows[0]?.group.name).toBe("app-router");
    const [own] = everyGroup(fixIn("routing monorepo"));
    expect(own?.fix?.version).toBeUndefined();
    expect(own?.fix?.ids).toEqual(["GO-2026-4321"]);
  });

  it.each([
    "Does not fix GHSA-aaaa-bbbb-cccc.",
    "Routine maintenance. See CVE-2026-12345.",
  ])("claims no fix from %s", (rationale) => {
    expect(idsFor(rationale)).toEqual([]);
  });
});

describe("tabs", () => {
  it.each<[name: string, tab: QueueTab, label: string]>([
    ["Forum security announcement", "action", "Security"],
    ["waited-out", "action", "Blocked"],
    ["undated-image", "action", "Age unverified"],
    ["schema-kit", "ready", "Ready"],
    ["session-store", "baking", "Baking"],
    ["cluster-os", "baking", "Baking, then manual"],
    ["relay-client", "baking", "Pending upstream"],
  ])("puts %s under %s as %s", (name, tab, label) => {
    const group = named(everyGroup(), name);
    expect(group.state.label).toBe(label);
    const tabs = (["action", "ready", "baking"] as const).filter((each) =>
      group.rows.some((row) => inTab(row, each)),
    );
    expect(tabs).toEqual([tab]);
  });

  it("leaves an unverified age under Baking when no version is named", () => {
    const [group] = everyGroup(
      keep(["undated-image"], (update) => ({
        ...update,
        targets: update.targets.map((target) => ({
          ...target,
          targetVersion: null,
        })),
      })),
    );
    expect(group?.rows.every((row) => inTab(row, "baking"))).toBe(true);
  });

  it("does not call an update ready while the scan is stale", () => {
    const { facet } = volume(same);
    if (facet.ranking === undefined) throw new Error("Missing ranking");
    const rows = buildRankedRows(
      keep(["schema-kit"])(facet.ranking),
      undefined,
      true,
      NOW,
    );
    expect(rows.map((row) => inTab(row, "ready"))).toEqual([false]);
    expect(rows.map((row) => inTab(row, "baking"))).toEqual([true]);
  });
});

describe("what a group says", () => {
  it("shows an installed version, not a target, for a bulletin", () => {
    const group = named(everyGroup(), "Forum security announcement");
    expect(groupVersion(group)).toEqual({
      text: "Installed 2.3.13",
      others: 0,
      type: "advisory",
    });
    expect(groupBake(group, NOW)).toEqual({ kind: "manual" });
  });

  it("counts the days waited and left, and never guesses an unknown date", () => {
    const groups = everyGroup();
    expect(groupBake(named(groups, "@stories/*"), NOW)).toMatchObject({
      kind: "baking",
      daysLeft: [9, 9],
      elapsed: 21,
      required: 30,
    });
    expect(groupBake(named(groups, "schema-kit"), NOW)).toEqual({
      kind: "baked",
      days: 41,
    });
    expect(groupBake(named(groups, "undated-image"), NOW)).toEqual({
      kind: "unverified",
    });
  });

  it("reflects only the updates that match the filters", () => {
    const { groups } = volume((queue) => {
      const { snapshot } = queue;
      return {
        ...queue,
        snapshot: {
          ...snapshot,
          candidates: snapshot.candidates.map((update) =>
            update.name === "@stories/docs"
              ? { ...update, blockers: ["Waiting."] }
              : update,
          ),
        },
      };
    });
    const all = named(
      visibleGroups(groups, () => true),
      "@stories/*",
    );
    expect(all).toMatchObject({
      total: 4,
      stateCount: 1,
      state: { label: "Baking, then blocked" },
    });
    const some = named(
      visibleGroups(groups, (row) => row.status === "baking"),
      "@stories/*",
    );
    expect(some.rows).toHaveLength(3);
    expect(some).toMatchObject({ total: 4, state: { label: "Baking" } });
  });

  it("shows the most important version change of a mixed group", () => {
    const [group] = everyGroup((queue) =>
      keep(["@stories/react", "@stories/vue", "@stories/docs"], (update) => ({
        ...update,
        targets: update.targets.map((target) =>
          update.name === "@stories/vue"
            ? { ...target, targetVersion: "2.0.0", updateType: "major" }
            : update.name === "@stories/docs"
              ? { ...target, targetVersion: "1.4.3", updateType: "patch" }
              : target,
        ),
      }))(queue),
    );
    if (group === undefined) throw new Error("Missing group");
    expect(groupVersion(group)).toEqual({
      text: "1.4.2 → 2.0.0",
      others: 2,
      type: "major",
    });
  });

  it("finds a group by package, file, bulletin and pull request", () => {
    const { groups } = volume(same);
    const find = (query: string): string[] =>
      visibleGroups(groups, (row, group) =>
        rowSearchText(row, group).includes(query),
      ).map(({ name }) => name);
    expect(find("app-router-dom")).toEqual(["example/app-router"]);
    expect(find("service-137")).toEqual(["schema-kit"]);
    expect(find("bulletin 4103")).toEqual(["Forum security announcement"]);
    expect(find("#5165")).toEqual(["library-002"]);
  });

  it("links every pull request, open ones first, and says how each ended", () => {
    const group = named(everyGroup(), "@forms/*");
    expect(
      groupPullRequests(group).map(({ number, state }) => [number, state]),
    ).toEqual([
      ["5170", "open"],
      ["5171", "open"],
      ["5160", "closed"],
    ]);
    // The row says "PR closed", so it links that one and counts the others.
    expect(group.state.label).toBe("PR closed");
    expect(leadPullRequest(group)).toMatchObject({
      pull: { number: "5160", state: "closed" },
      others: "2 open",
    });
  });
});

describe("sorting", () => {
  it("sorts by urgency whatever the state", () => {
    const groups = everyGroup();
    const urgencies = sortGroups(groups, "urgency", NOW).map(
      (group) => groupUrgency(group).value,
    );
    const order = ["high", "medium", "low"];
    expect(urgencies).toEqual(
      urgencies.toSorted(
        (left, right) => order.indexOf(left) - order.indexOf(right),
      ),
    );
    expect(new Set(urgencies).size).toBe(3);
    expect(sortGroups(groups, "priority", NOW)).toEqual(groups);
  });

  it("sorts by name, bake age and effort, with unknown figures last", () => {
    const groups = everyGroup(
      keep(["schema-kit", "undated-image", "@stories/react"]),
    );
    const names = (sort: Parameters<typeof sortGroups>[1]): string[] =>
      sortGroups(groups, sort, NOW).map(({ name }) => name);
    expect(names("name")).toEqual([
      "@stories/react",
      "schema-kit",
      "undated-image",
    ]);
    expect(names("bake")).toEqual([
      "schema-kit",
      "@stories/react",
      "undated-image",
    ]);
    expect(names("effort")).toEqual([
      "schema-kit",
      "@stories/react",
      "undated-image",
    ]);
  });
});
