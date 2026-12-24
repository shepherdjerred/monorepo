import type { Database } from "#infrastructure/database.ts";
import { approvalQueue } from "#infrastructure/selection/views.ts";
import type {
  HubSearchItem,
  HubSearchResponse,
} from "#shared/hub/search-contract.ts";
import { commitPage } from "./commits.ts";
import { listedRecord, readGridRecord } from "./grid.ts";

function matchesNeedle(
  needle: string,
  ...fields: (string | null | undefined)[]
): boolean {
  return fields.some((field) => field?.toLowerCase().includes(needle) === true);
}

export type DeliverySearchInputs = {
  readonly approvals: readonly {
    readonly id: string;
    readonly serviceId: string;
    readonly environmentId: string;
  }[];
  readonly services: ReadonlyMap<string, { readonly title: string }>;
  readonly deployments: readonly {
    readonly id: string;
    readonly serviceId: string;
    readonly environmentId: string;
    readonly status: string;
    readonly kind: string;
  }[];
  readonly commits: readonly {
    readonly sha: string;
    readonly title: string | null;
    readonly author: string | null;
    readonly verdict: string;
  }[];
};

/** Pure matcher over fetched Delivery snapshots, used by `searchDelivery` and unit tests. */
export function matchDeliverySearch(
  inputs: DeliverySearchInputs,
  rawQuery: string,
  limit: number,
): HubSearchResponse {
  const needle = rawQuery.trim().toLowerCase();
  if (needle === "") {
    return { items: [] };
  }

  const items: HubSearchItem[] = [];
  const seen = new Set<string>();
  const push = (item: HubSearchItem): void => {
    if (items.length >= limit || seen.has(item.id)) return;
    seen.add(item.id);
    items.push(item);
  };

  for (const approval of inputs.approvals) {
    if (
      matchesNeedle(
        needle,
        approval.id,
        approval.serviceId,
        approval.environmentId,
        "approval",
        "pending",
      )
    ) {
      push({
        id: `approval:${approval.id}`,
        kind: "approval",
        label: `Approval: ${approval.serviceId} → ${approval.environmentId}`,
        detail: approval.id,
        path: `/deployments/${encodeURIComponent(approval.id)}`,
      });
    }
  }

  for (const [serviceId, meta] of inputs.services) {
    const title = meta.title;
    if (matchesNeedle(needle, serviceId, title)) {
      push({
        id: `service:${serviceId}`,
        kind: "service",
        label: title,
        detail: `${serviceId} · Delivery pipeline`,
        path: `/pipelines/${encodeURIComponent(serviceId)}`,
      });
    }
  }

  for (const deployment of inputs.deployments) {
    if (
      matchesNeedle(
        needle,
        deployment.id,
        deployment.serviceId,
        deployment.environmentId,
        deployment.status,
        deployment.kind,
      )
    ) {
      push({
        id: `deployment:${deployment.id}`,
        kind: "deployment",
        label: `${deployment.serviceId} (${deployment.environmentId})`,
        detail: `${deployment.status} · ${deployment.kind}`,
        path: `/deployments/${encodeURIComponent(deployment.id)}`,
      });
    }
  }

  for (const commit of inputs.commits) {
    if (
      matchesNeedle(
        needle,
        commit.sha,
        commit.title,
        commit.author,
        commit.verdict,
      )
    ) {
      push({
        id: `commit:${commit.sha}`,
        kind: "commit",
        label: commit.title ?? commit.sha.slice(0, 7),
        detail: `${commit.sha.slice(0, 7)} · ${commit.verdict}`,
        path: `/commits/${encodeURIComponent(commit.sha)}`,
      });
    }
  }

  return { items };
}

/**
 * Lightweight read-only Delivery search matching pending approvals, active
 * services, recent deployments, and recent commits for Hub's federated ⌘K.
 */
export async function searchDelivery(
  database: Database,
  rawQuery: string,
  limit: number,
): Promise<HubSearchResponse> {
  if (rawQuery.trim() === "") {
    return { items: [] };
  }

  const [approvals, gridRecord, deployments, commits] = await Promise.all([
    approvalQueue(database),
    readGridRecord(database),
    database.deployment.findMany({
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 40,
      select: {
        id: true,
        serviceId: true,
        environmentId: true,
        status: true,
        kind: true,
      },
    }),
    commitPage(database, {}),
  ]);

  const { services } = listedRecord(gridRecord);
  return matchDeliverySearch(
    {
      approvals,
      services,
      deployments,
      commits: commits.items,
    },
    rawQuery,
    limit,
  );
}
