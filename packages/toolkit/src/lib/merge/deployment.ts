import { z } from "zod";
import type {
  MergeStatus,
  MergeTiming,
} from "@shepherdjerred/ops-model/merge.ts";
import { GitHubClient } from "#lib/ci/github.ts";
import { githubToken } from "#lib/ci/process.ts";
import { deliveryClient } from "#lib/delivery/client.ts";
import { LandingPullSchema, pullPath } from "#lib/git-spice/merge-stack.ts";
import { loadToolkitConfig } from "#lib/toolkit-config.ts";

type Version = {
  id: string;
  serviceId: string;
  components: Readonly<
    Record<
      string,
      { serviceId: string; sourceRevision: string; component: string }
    >
  >;
};
type Deployment = {
  id: string;
  versionSetRevisionId: string;
  serviceId: string;
  environmentId: string;
  status: string;
  kind: string;
  createdAt: string;
  finishedAt: string | null;
};
type Evidence = {
  serviceId: string;
  component?: string | undefined;
  sourceRevision: string;
  environmentId: string;
  versionSetRevisionId: string;
  deploymentId: string;
  mergedAt: string;
  finishedAt: string;
};
export type TimingReport = {
  id: string;
  service?: string;
  component?: string | undefined;
  attempts: (Omit<MergeTiming["attempts"][number], "deployMs"> & {
    deployMs: number | null;
    deployment?: Evidence;
  })[];
};
const MergedPullSchema = LandingPullSchema.extend({
  merged_at: z.iso.datetime().nullable(),
});

type Source = {
  service: string;
  tip: string;
  mergedAt: string;
  component?: string | undefined;
};
function matchesSource(version: Version, source: Source) {
  const scoped = Object.entries(version.components).filter(
    ([key]) => source.component === undefined || key === source.component,
  );
  return (
    scoped.length > 0 &&
    scoped.every(
      ([key, artifact]) =>
        artifact.component === key &&
        artifact.serviceId === source.service &&
        artifact.sourceRevision === source.tip,
    )
  );
}

export function productionDeployment(
  source: Source,
  versions: readonly Version[],
  deployments: readonly Deployment[],
): Evidence | null {
  const { service, tip, mergedAt } = source;
  const environmentId = service + "/prod";
  const byId = new Map(
    versions.filter((v) => v.serviceId === service).map((v) => [v.id, v]),
  );
  const eligible = deployments.filter(
    (d) =>
      d.serviceId === service &&
      d.environmentId === environmentId &&
      d.status === "succeeded" &&
      ["deploy", "promote"].includes(d.kind) &&
      Date.parse(d.createdAt) >= Date.parse(mergedAt) &&
      d.finishedAt !== null &&
      Date.parse(d.finishedAt) >= Date.parse(d.createdAt),
  );
  for (const deployment of eligible.toSorted(
    (a, b) => Date.parse(a.finishedAt ?? "") - Date.parse(b.finishedAt ?? ""),
  )) {
    const version = byId.get(deployment.versionSetRevisionId);
    // An earlier success missing its immutable version makes "first" unprovable.
    if (!version || deployment.finishedAt === null) return null;
    if (matchesSource(version, source))
      return {
        serviceId: service,
        sourceRevision: tip,
        component: source.component,
        environmentId,
        versionSetRevisionId: version.id,
        deploymentId: deployment.id,
        mergedAt,
        finishedAt: deployment.finishedAt,
      };
  }
  return null;
}

/** Read only the bounded newest-first production history. If the read stops
 * before reaching merge time, leave the duration unknown. */
async function productionHistory(
  client: ReturnType<typeof deliveryClient>,
  service: string,
  mergedAt: string,
) {
  const results: Deployment[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 3; page++) {
    const response = await client.deployments({
      serviceId: service,
      environmentId: service + "/prod",
      status: "succeeded",
      cursor,
    });
    results.push(...response.items);
    if (
      response.nextCursor === null ||
      response.items.some(
        (row) => Date.parse(row.createdAt) < Date.parse(mergedAt),
      )
    )
      return results;
    cursor = response.nextCursor;
  }
  return [];
}

async function deliveryEvidence(
  status: MergeStatus,
  service: string,
  tip: string,
  component?: string,
) {
  const top = status.members.at(-1);
  if (!top) return null;
  const github = new GitHubClient(await githubToken());
  const pr = await github.read(
    pullPath(top.pr),
    MergedPullSchema,
    AbortSignal.timeout(15_000),
  );
  if (
    pr.number !== top.pr ||
    pr.head.sha !== top.headSha ||
    pr.merge_commit_sha !== tip ||
    pr.state !== "closed" ||
    !pr.merged ||
    pr.merged_at === null
  )
    return null;
  const config = await loadToolkitConfig();
  const delivery = deliveryClient(await config.value("deliveryUrl"));
  const [versions, rows] = await Promise.all([
    delivery.versions(service),
    productionHistory(delivery, service, pr.merged_at),
  ]);
  return productionDeployment(
    { service, tip, mergedAt: pr.merged_at, component },
    versions,
    rows,
  );
}

export async function timingWithDelivery(
  timing: MergeTiming,
  status: MergeStatus,
  scope: { service: string; component?: string | undefined },
  read: typeof deliveryEvidence = deliveryEvidence,
): Promise<TimingReport> {
  const report = { ...timing, ...scope };
  const tip = status.commits.at(-1);
  if (
    tip === undefined ||
    timing.id !== status.id ||
    !["merged", "landed"].includes(status.state)
  )
    return report;
  const attempt = timing.attempts.find(
    (a) => a.attempt === status.attempt && a.tipSha === tip,
  );
  if (!attempt) return report;
  const deployment = await read(status, scope.service, tip, scope.component);
  if (!deployment) return report;
  const deployMs =
    Date.parse(deployment.finishedAt) - Date.parse(deployment.mergedAt);
  return {
    ...report,
    attempts: report.attempts.map((row) =>
      row === attempt ? { ...row, deployMs, deployment } : row,
    ),
  };
}
