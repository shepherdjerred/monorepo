import type { Link } from "@shepherdjerred/ops-model/snapshot.ts";
import {
  githubCommitLink,
  TEMPORAL_NAMESPACE,
  TOOL_HOSTS,
  woodpeckerPipelineLink,
} from "@shepherdjerred/ops-model/tool-links.ts";
import { buildGrafanaExploreUrl, url } from "./urls.ts";

/** Links from one failure to the evidence other tools hold about it. */

/** CI numbers a release 1,000,000 above its pipeline (`CI_RELEASE_NUMBER`). */
const RELEASE_NUMBER_OFFSET = 1_000_000;
const RELEASE_NUMBER = /^(?:\d+\.\d+\.\d+-)?(1\d{6})$/u;
const RELEASE_COMMIT = /(?:^|[+-])([0-9a-f]{12,40})$/u;

/**
 * Where a deployed version came from: its commit when the version names one,
 * else the pipeline that built it, whose page names the commit. Undefined for
 * a version that records neither, such as `0.1.0`.
 */
export function releaseSourceLink(version: string): Link | undefined {
  const releaseNumber = RELEASE_NUMBER.exec(version)?.[1];
  if (releaseNumber !== undefined)
    return woodpeckerPipelineLink(
      Number(releaseNumber) - RELEASE_NUMBER_OFFSET,
    );
  const sha = RELEASE_COMMIT.exec(version)?.[1];
  return sha === undefined ? undefined : githubCommitLink(sha);
}

/** One run of a workflow, or its latest run when `runId` is unknown. */
export function temporalRunLink(input: {
  workflowId: string;
  runId?: string | undefined;
  namespace?: string | undefined;
}): Link {
  const workflow = `namespaces/${encodeURIComponent(input.namespace ?? TEMPORAL_NAMESPACE)}/workflows/${encodeURIComponent(input.workflowId)}`;
  return {
    kind: "temporal",
    label: "Temporal run",
    url: url(
      TOOL_HOSTS.temporal,
      input.runId === undefined
        ? workflow
        : `${workflow}/${encodeURIComponent(input.runId)}/history`,
    ),
  };
}

const EVENT_WINDOW_MS = 5 * 60_000;

function eventRange(atMs: number) {
  return {
    from: String(Math.max(0, atMs - EVENT_WINDOW_MS)),
    to: String(atMs + EVENT_WINDOW_MS),
  };
}

/** Grafana Explore on one Tempo trace, searched around `atMs`. */
export function grafanaTempoTraceExploreUrl(input: {
  grafanaUrl: string;
  traceId: string;
  atMs: number;
}): string {
  const datasource = { type: "tempo", uid: "tempo" };
  return buildGrafanaExploreUrl(input.grafanaUrl, {
    a: {
      datasource: datasource.uid,
      queries: [
        {
          refId: "A",
          datasource,
          queryType: "traceql",
          query: input.traceId,
        },
      ],
      range: eventRange(input.atMs),
    },
  });
}

/** Grafana Explore on a workload's Loki logs, five minutes either side. */
export function grafanaLokiWorkloadExploreUrl(input: {
  grafanaUrl: string;
  namespaces: readonly string[];
  pod?: string | undefined;
  atMs: number;
}): string {
  const datasource = { type: "loki", uid: "loki" };
  const labels = [
    `namespace=~${JSON.stringify(input.namespaces.join("|"))}`,
    ...(input.pod === undefined ? [] : [`pod=${JSON.stringify(input.pod)}`]),
  ];
  return buildGrafanaExploreUrl(input.grafanaUrl, {
    a: {
      datasource: datasource.uid,
      queries: [
        {
          refId: "A",
          datasource,
          editorMode: "code",
          queryType: "range",
          expr: `{${labels.join(", ")}}`,
        },
      ],
      range: eventRange(input.atMs),
    },
  });
}
