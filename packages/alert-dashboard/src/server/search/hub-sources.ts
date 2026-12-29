import type { HubFederatedSearchItem } from "@shepherdjerred/console-client/hub-search";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import type { z } from "zod";

import { parseCanonicalEntityRef } from "./ranking.ts";
import {
  MergeBatchItemSchema,
  MergeBatchListSchema,
  MergeTrainListSchema,
  SecurityFindingItemSchema,
  SecurityFindingsListSchema,
  SecurityPointsListSchema,
  SecurityProjectsListSchema,
} from "#server/search-source-schemas";
import {
  PER_SOURCE_LIMIT,
  absoluteHref,
  fetchInternalTrpc,
  type InternalRequestFn,
} from "#server/search-sources";

const EXACT_SECURITY_REF_RE = /^SEC-\d+$/iu;
const SECURITY_POINTS_MAX_PROJECTS = 6;

type MergeBatch = z.infer<typeof MergeBatchItemSchema>;
type MergeTrain = z.infer<typeof MergeTrainListSchema>["items"][number];

async function fetchInternalJson<T extends z.ZodType>(params: {
  readonly internalRequest: InternalRequestFn;
  readonly path: string;
  readonly schema: T;
  readonly signal: AbortSignal;
  readonly headers: Readonly<Record<string, string>>;
}): Promise<z.infer<T> | null> {
  const response = await params.internalRequest(
    params.path,
    params.signal,
    params.headers,
  );
  if (response.status === 404 || response.status === 401) {
    await response.body?.cancel();
    return null;
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`HTTP ${String(response.status)}`);
  }
  return params.schema.parse(await response.json());
}

function formatMergeBatchItem(batch: MergeBatch): HubFederatedSearchItem {
  const prs = batch.members.map((m) => `#${String(m.pr)}`).join(", ");
  const label = prs === "" ? batch.id : `${batch.id} · ${prs}`;
  const detail = [batch.state, batch.mode, batch.trainId]
    .filter(Boolean)
    .join(" · ");
  return {
    id: `merge:${batch.id}`,
    category: "Merge",
    label,
    ...(detail === "" ? {} : { detail }),
    href: absoluteHref(
      APP_HOSTS.hub,
      `/merge?batch=${encodeURIComponent(batch.id)}`,
    ),
    icon: "git-branch",
  };
}

function formatMergeTrainItem(train: MergeTrain): HubFederatedSearchItem {
  const label =
    train.branchName === null || train.branchName === undefined
      ? train.id
      : `${train.id} · ${train.branchName}`;
  const detail = [train.state, `${String(train.members.length)} batches`]
    .filter(Boolean)
    .join(" · ");
  return {
    id: `merge-train:${train.id}`,
    category: "Merge",
    label,
    ...(detail === "" ? {} : { detail }),
    href: absoluteHref(
      APP_HOSTS.hub,
      `/merge?q=${encodeURIComponent(train.id)}`,
    ),
    icon: "git-branch",
  };
}

function matchesMergeBatch(batch: MergeBatch, needle: string): boolean {
  return (
    batch.id.toLowerCase().includes(needle) ||
    batch.state.toLowerCase().includes(needle) ||
    (batch.trainId?.toLowerCase().includes(needle) ?? false) ||
    (batch.incidentId?.toLowerCase().includes(needle) ?? false) ||
    (batch.reason?.toLowerCase().includes(needle) ?? false) ||
    batch.members.some(
      (m) =>
        String(m.pr) === needle ||
        `#${String(m.pr)}` === needle ||
        (m.branch?.toLowerCase().includes(needle) ?? false),
    )
  );
}

function matchesMergeTrain(train: MergeTrain, needle: string): boolean {
  return (
    train.id.toLowerCase().includes(needle) ||
    train.state.toLowerCase().includes(needle) ||
    (train.branchName?.toLowerCase().includes(needle) ?? false) ||
    (train.incidentId?.toLowerCase().includes(needle) ?? false) ||
    (train.reason?.toLowerCase().includes(needle) ?? false) ||
    train.members.some(
      (m) =>
        m.batchId.toLowerCase().includes(needle) ||
        (m.prs?.some(
          (pr) => String(pr) === needle || `#${String(pr)}` === needle,
        ) ??
          false),
    )
  );
}

export async function searchInternalMerge(
  internalRequest: InternalRequestFn,
  query: string,
  signal: AbortSignal,
  token: string,
): Promise<readonly HubFederatedSearchItem[]> {
  const headers = { authorization: `Bearer ${token}` };
  const exactRef = parseCanonicalEntityRef(query);
  const directBatchPromise =
    exactRef?.startsWith("MB-") === true
      ? fetchInternalJson({
          internalRequest,
          path: `/api/merge/internal/v1/batches/${encodeURIComponent(exactRef)}`,
          schema: MergeBatchItemSchema,
          signal,
          headers,
        })
      : Promise.resolve(null);

  const [directBatch, batchesList, trainsList] = await Promise.allSettled([
    directBatchPromise,
    fetchInternalJson({
      internalRequest,
      path: "/api/merge/internal/v1/batches",
      schema: MergeBatchListSchema,
      signal,
      headers,
    }),
    fetchInternalJson({
      internalRequest,
      path: "/api/merge/internal/v1/trains",
      schema: MergeTrainListSchema,
      signal,
      headers,
    }),
  ]);

  const directHit =
    directBatch.status === "fulfilled" ? directBatch.value : null;
  if (
    directHit === null &&
    batchesList.status === "rejected" &&
    trainsList.status === "rejected"
  ) {
    throw batchesList.reason;
  }

  const needle = query.toLowerCase();
  const batches: MergeBatch[] = [];
  if (directHit !== null) {
    batches.push(directHit);
  }
  if (batchesList.status === "fulfilled" && batchesList.value !== null) {
    for (const batch of batchesList.value.items) {
      if (
        !batches.some((existing) => existing.id === batch.id) &&
        matchesMergeBatch(batch, needle)
      ) {
        batches.push(batch);
      }
    }
  }
  const trains: MergeTrain[] =
    trainsList.status === "fulfilled" && trainsList.value !== null
      ? trainsList.value.items.filter((train) =>
          matchesMergeTrain(train, needle),
        )
      : [];

  return [
    ...batches
      .slice(0, PER_SOURCE_LIMIT)
      .map((batch) => formatMergeBatchItem(batch)),
    ...trains
      .slice(0, PER_SOURCE_LIMIT)
      .map((train) => formatMergeTrainItem(train)),
  ].slice(0, PER_SOURCE_LIMIT);
}

async function searchInternalSecurityPoints(
  internalRequest: InternalRequestFn,
  query: string,
  signal: AbortSignal,
): Promise<readonly HubFederatedSearchItem[]> {
  const projects = await fetchInternalTrpc({
    internalRequest,
    path: "/api/security/trpc/listProjects",
    schema: SecurityProjectsListSchema,
    signal,
  });
  if (projects === null || projects.length === 0) return [];
  const settled = await Promise.allSettled(
    projects.slice(0, SECURITY_POINTS_MAX_PROJECTS).map(async (project) => {
      const input = encodeURIComponent(
        JSON.stringify({
          projectSlug: project.slug,
          search: query,
          limit: PER_SOURCE_LIMIT,
        }),
      );
      const points = await fetchInternalTrpc({
        internalRequest,
        path: `/api/security/trpc/listPoints?input=${input}`,
        schema: SecurityPointsListSchema,
        signal,
      });
      return (points ?? []).map((point): HubFederatedSearchItem => {
        const detail = [point.lane, point.status, point.filePath]
          .filter(Boolean)
          .join(" · ");
        return {
          id: `security-point:${point.id}`,
          category: "Security",
          label: point.title,
          ...(detail === "" ? {} : { detail }),
          href: absoluteHref(
            APP_HOSTS.hub,
            `/security/${encodeURIComponent(project.slug)}`,
          ),
          icon: "shield",
        };
      });
    }),
  );
  return settled
    .flatMap((res) => (res.status === "fulfilled" ? res.value : []))
    .slice(0, PER_SOURCE_LIMIT);
}

export async function searchInternalSecurity(
  internalRequest: InternalRequestFn,
  query: string,
  signal: AbortSignal,
): Promise<readonly HubFederatedSearchItem[]> {
  const trimmed = query.trim();
  const exactRef = EXACT_SECURITY_REF_RE.test(trimmed)
    ? trimmed.toUpperCase()
    : null;
  const directPromise =
    exactRef === null
      ? Promise.resolve(null)
      : fetchInternalTrpc({
          internalRequest,
          path: `/api/security/trpc/getFinding?input=${encodeURIComponent(JSON.stringify({ ref: exactRef }))}`,
          schema: SecurityFindingItemSchema,
          signal,
        });
  const findingsInput = encodeURIComponent(
    JSON.stringify({ search: trimmed, limit: PER_SOURCE_LIMIT }),
  );
  const findingsPromise = fetchInternalTrpc({
    internalRequest,
    path: `/api/security/trpc/listFindings?input=${findingsInput}`,
    schema: SecurityFindingsListSchema,
    signal,
  });
  const pointsPromise = searchInternalSecurityPoints(
    internalRequest,
    trimmed,
    signal,
  );

  const [directResult, findingsResult, pointsResult] = await Promise.allSettled(
    [directPromise, findingsPromise, pointsPromise],
  );
  const directFinding =
    directResult.status === "fulfilled" ? directResult.value : null;
  const pointItems =
    pointsResult.status === "fulfilled" ? pointsResult.value : [];
  if (
    directFinding === null &&
    findingsResult.status === "rejected" &&
    pointItems.length === 0
  ) {
    throw findingsResult.reason;
  }

  const findings: z.infer<typeof SecurityFindingItemSchema>[] = [];
  if (directFinding !== null) {
    findings.push(directFinding);
  }
  if (findingsResult.status === "fulfilled" && findingsResult.value !== null) {
    for (const finding of findingsResult.value) {
      if (!findings.some((item) => item.identifier === finding.identifier)) {
        findings.push(finding);
      }
    }
  }
  const findingItems: HubFederatedSearchItem[] = findings
    .slice(0, PER_SOURCE_LIMIT)
    .map((finding) => ({
      id: `security:${finding.identifier}`,
      category: "Security",
      label: `${finding.identifier} · ${finding.title}`,
      detail: [finding.severity, finding.status, finding.projectSlug]
        .filter(Boolean)
        .join(" · "),
      href: absoluteHref(
        APP_HOSTS.hub,
        `/security/${encodeURIComponent(finding.projectSlug)}/findings/${encodeURIComponent(finding.identifier)}`,
      ),
      icon: "shield",
    }));
  return [...findingItems, ...pointItems];
}
