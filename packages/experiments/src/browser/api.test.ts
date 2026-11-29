import { Loaded } from "@shepherdjerred/loaded/index.ts";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Experiment } from "@shepherdjerred/experiments/contract";
import { experimentDetailQuery, experimentListQuery } from "./api.ts";

const API = "/api/v1/experiments";
const { plan, originalPlan, originalReviewDate, timeline, ...summary } = {
  id: "00000000-0000-4000-8000-000000000001",
  revision: 1,
  title: "Example experiment",
  owner: "example-operator",
  status: "draft",
  reviewDate: null,
  createdAt: "2026-11-28T12:00:00Z",
  updatedAt: "2026-11-28T12:00:00Z",
  startedAt: null,
  decidedAt: null,
  isDue: false,
  decision: null,
  plan: {
    change: "",
    hypothesis: "",
    scope: "",
    successCriteria: "",
    measurementMethod: "",
    baseline: "",
    guardrails: "",
  },
  originalPlan: null,
  originalReviewDate: null,
  timeline: [],
} satisfies Experiment;
const list = { items: [summary] };
const record = { ...summary, plan, originalPlan, originalReviewDate, timeline };

function failure(status: number): Response {
  return Response.json(
    { error: `Request failed (${String(status)})` },
    { status },
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("experiment query outcomes", () => {
  it("retains usable data for an ordinary refresh failure", async () => {
    const client = new QueryClient();
    const listOptions = experimentListQuery(API, "all", "");
    const observer = new QueryObserver(client, listOptions);
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json(list))
      .mockResolvedValueOnce(failure(503));
    vi.stubGlobal("fetch", fetch);

    await observer.refetch();
    const refresh = await observer.refetch();

    expect(Loaded.fromQueryOutcome(refresh)).toMatchObject({
      status: "degraded",
      data: list,
      errors: [{ error: { status: 503 } }],
    });
  });

  it.each([401, 403])(
    "clears sibling reads after HTTP %i until fresh success",
    async (status) => {
      const client = new QueryClient();
      const listOptions = experimentListQuery(API, "all", "");
      const detailOptions = experimentDetailQuery(API, record.id);
      const otherOptions = experimentListQuery("/api/experiments", "all", "");
      const lateDetail = Promise.withResolvers<Response>();
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(Response.json(list))
        .mockResolvedValueOnce(Response.json(record))
        .mockResolvedValueOnce(Response.json(list))
        .mockImplementationOnce(() => lateDetail.promise)
        .mockResolvedValueOnce(failure(status))
        .mockResolvedValueOnce(failure(500))
        .mockResolvedValueOnce(Response.json(record));
      vi.stubGlobal("fetch", fetch);

      await client.query(listOptions);
      await client.query(detailOptions);
      await client.query(otherOptions);
      const detailObserver = new QueryObserver(client, detailOptions);
      const refresh = detailObserver.refetch();
      const signal = fetch.mock.calls[3]?.[1]?.signal;

      const denial = await client.query(listOptions);
      expect(denial).toMatchObject({ kind: "unavailable", error: { status } });
      expect(signal?.aborted).toBe(true);
      lateDetail.resolve(Response.json(record));
      await refresh;
      expect(client.getQueryData(detailOptions.queryKey)).toEqual(denial);
      expect(client.getQueryData(otherOptions.queryKey)).toEqual({
        kind: "data",
        value: list,
      });

      expect(
        Loaded.fromQueryOutcome(await detailObserver.refetch()),
      ).toMatchObject({
        status: "error",
        errors: [{ error: { status } }, { error: { status: 500 } }],
      });
      expect(
        Loaded.fromQueryOutcome(await detailObserver.refetch()),
      ).toMatchObject({
        status: "done",
        data: record,
      });
    },
  );

  it("clears a missing detail without clearing the rest of the scope", async () => {
    const client = new QueryClient();
    const listOptions = experimentListQuery(API, "all", "");
    const detailOptions = experimentDetailQuery(API, record.id);
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(Response.json(list))
        .mockResolvedValueOnce(Response.json(record))
        .mockResolvedValueOnce(failure(404))
        .mockResolvedValueOnce(failure(500)),
    );
    await client.query(listOptions);
    const detail = new QueryObserver(client, detailOptions);
    await detail.refetch();
    await detail.refetch();

    expect(Loaded.fromQueryOutcome(await detail.refetch())).toMatchObject({
      status: "error",
      errors: [{ error: { status: 404 } }, { error: { status: 500 } }],
    });
    expect(client.getQueryData(listOptions.queryKey)).toEqual({
      kind: "data",
      value: list,
    });
  });
});
