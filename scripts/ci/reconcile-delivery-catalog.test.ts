import { describe, expect, test } from "vitest";
import {
  parseMainPipelineCoordinates,
  reconcileMainCatalog,
} from "./reconcile-delivery-catalog.ts";

const SHA = "a".repeat(40);
const REV = `sha256:${"b".repeat(64)}`;

describe("reconcile-delivery-catalog", () => {
  test("parses positive safe integer pipeline number and 40-char commit SHA", () => {
    expect(
      parseMainPipelineCoordinates({
        CI_PIPELINE_NUMBER: "4210",
        CI_COMMIT_SHA: SHA,
      }),
    ).toEqual({ pipelineNumber: 4210, commitSha: SHA });
    for (const bad of ["", "0", "-1", "012", "abc"]) {
      expect(() =>
        parseMainPipelineCoordinates({
          CI_PIPELINE_NUMBER: bad,
          CI_COMMIT_SHA: SHA,
        }),
      ).toThrow(/CI_PIPELINE_NUMBER/u);
    }
    expect(() =>
      parseMainPipelineCoordinates({
        CI_PIPELINE_NUMBER: "10",
        CI_COMMIT_SHA: "not-a-sha",
      }),
    ).toThrow();
  });

  test("posts { pipelineNumber, commitSha } and parses reconciled and skipped-stale responses", async () => {
    const seen: { url: string; auth: string | null; body: unknown }[] = [];
    const reconciled = await reconcileMainCatalog({
      deliveryUrl: "http://delivery.delivery.svc.cluster.local:7353/",
      token: "publisher-token",
      pipelineNumber: 500,
      commitSha: SHA,
      fetch: async (input, init) => {
        seen.push({
          url:
            typeof input === "string"
              ? input
              : input instanceof URL
                ? input.href
                : input.url,
          auth: new Headers(init?.headers).get("authorization"),
          body: JSON.parse(typeof init?.body === "string" ? init.body : "{}"),
        });
        return Response.json({
          status: "reconciled",
          pipelineNumber: 500,
          commitSha: SHA,
          catalogRevision: REV,
          created: {
            services: 1,
            environments: 1,
            recipes: 1,
            configurations: 1,
            edges: 0,
            carriedSelections: 0,
          },
          unchanged: 42,
          refused: [],
        });
      },
    });
    expect(seen).toEqual([
      {
        url: "http://delivery.delivery.svc.cluster.local:7353/api/v1/catalog/reconcile-main",
        auth: "Bearer publisher-token",
        body: { pipelineNumber: 500, commitSha: SHA },
      },
    ]);
    expect(reconciled.status).toBe("reconciled");

    const stale = await reconcileMainCatalog({
      deliveryUrl: "http://delivery.delivery.svc.cluster.local:7353",
      token: "publisher-token",
      pipelineNumber: 499,
      commitSha: SHA,
      fetch: async () =>
        Response.json({
          status: "skipped-stale",
          pipelineNumber: 499,
          commitSha: SHA,
          lastReconciledPipelineNumber: 500,
          lastReconciledCommitSha: SHA,
          lastCatalogRevision: REV,
        }),
    });
    expect(stale.status).toBe("skipped-stale");
  });

  test("throws on non-2xx responses", async () => {
    await expect(
      reconcileMainCatalog({
        deliveryUrl: "http://delivery.delivery.svc.cluster.local:7353",
        token: "publisher-token",
        pipelineNumber: 500,
        commitSha: SHA,
        fetch: async () => new Response("forbidden", { status: 403 }),
      }),
    ).rejects.toThrow(/403/u);
  });
});
