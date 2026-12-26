import { describe, expect, it } from "vitest";
import {
  grafanaLokiWorkloadExploreUrl,
  grafanaTempoTraceExploreUrl,
  releaseSourceLink,
  temporalRunLink,
} from "./evidence.ts";
import {
  temporalWorkflowLink,
  TOOL_HOSTS,
} from "@shepherdjerred/ops-model/tool-links.ts";

const pane = (href: string) => new URL(href).searchParams.get("panes") ?? "";

describe("links to the evidence around a failure", () => {
  it("links one Temporal run in its own namespace", () => {
    expect(
      temporalRunLink({
        workflowId: "ddns/sync",
        runId: "run-1",
        namespace: "dev",
      }).url,
    ).toBe(
      "https://temporal-ui.tailnet-1a49.ts.net/namespaces/dev/workflows/ddns%2Fsync/run-1/history",
    );
    expect(temporalRunLink({ workflowId: "ddns/sync" }).url).toBe(
      temporalWorkflowLink("ddns/sync").url,
    );
  });

  it("finds the commit or the pipeline behind a version", () => {
    const pipeline = "https://woodpecker.sjer.red/repos/1/pipeline/30800";
    expect(releaseSourceLink("1030800")?.url).toBe(pipeline);
    expect(releaseSourceLink("2.0.0-1030800")?.url).toBe(pipeline);
    expect(releaseSourceLink("0.1.0+08c86152a011")?.url).toBe(
      "https://github.com/shepherdjerred/monorepo/commit/08c86152a011",
    );
    expect(releaseSourceLink("a".repeat(40))?.url).toBe(
      `https://github.com/shepherdjerred/monorepo/commit/${"a".repeat(40)}`,
    );
    for (const version of [
      "0.1.0",
      "2.0.0-4479",
      "wiki-sjer-red@turbo:c906c0b0676ed261",
    ])
      expect(releaseSourceLink(version)).toBeUndefined();
  });

  it("opens a trace and a workload's logs around a moment", () => {
    const atMs = Date.parse("2026-12-25T12:00:00Z");
    const range = `"range":{"from":"${String(atMs - 300_000)}","to":"${String(atMs + 300_000)}"}`;
    const trace = pane(
      grafanaTempoTraceExploreUrl({
        grafanaUrl: TOOL_HOSTS.grafana,
        traceId: "abcdef0123456789",
        atMs,
      }),
    );
    expect(trace).toContain('"uid":"tempo"');
    expect(trace).toContain('"query":"abcdef0123456789"');
    expect(trace).toContain(range);
    const logs = pane(
      grafanaLokiWorkloadExploreUrl({
        grafanaUrl: TOOL_HOSTS.grafana,
        namespaces: ["scout-beta", "scout-prod"],
        pod: "scout-0",
        atMs,
      }),
    );
    expect(logs).toContain(
      String.raw`{namespace=~\"scout-beta|scout-prod\", pod=\"scout-0\"}`,
    );
    expect(logs).toContain(range);
  });
});
