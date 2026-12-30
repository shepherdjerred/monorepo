import { Loaded } from "@shepherdjerred/loaded/index.ts";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Experiment } from "@shepherdjerred/experiments/contract";
import { experimentDetailQuery, experimentListQuery } from "./api.ts";
import { experimentsApi } from "./client.ts";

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
  evidenceCount: 0,
  lastEvidenceAt: null,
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

/** A tRPC batch answer: one procedure, so one envelope. */
function answer(data: unknown): Response {
  return Response.json([{ result: { data } }]);
}

function failure(status: number): Response {
  return Response.json(
    [
      {
        error: {
          message: `Request failed (${String(status)})`,
          code: -32_603,
          data: { code: "INTERNAL_SERVER_ERROR", httpStatus: status },
        },
      },
    ],
    { status },
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("experiment query outcomes", () => {
  it("retains usable data for an ordinary refresh failure", async () => {
    const client = new QueryClient();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(answer(list))
      .mockResolvedValueOnce(failure(503));
    vi.stubGlobal("fetch", fetch);
    const listOptions = experimentListQuery(
      experimentsApi(client, API),
      "all",
      "",
    );
    const observer = new QueryObserver(client, listOptions);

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
      const lateDetail = Promise.withResolvers<Response>();
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(answer(list))
        .mockResolvedValueOnce(answer(record))
        .mockResolvedValueOnce(answer(list))
        .mockImplementationOnce(() => lateDetail.promise)
        .mockResolvedValueOnce(failure(status))
        .mockResolvedValueOnce(failure(500))
        .mockResolvedValueOnce(answer(record));
      vi.stubGlobal("fetch", fetch);
      const experiments = experimentsApi(client, API);
      const listOptions = experimentListQuery(experiments, "all", "");
      const detailOptions = experimentDetailQuery(experiments, record.id);
      const otherOptions = experimentListQuery(
        experimentsApi(client, "/api/experiments"),
        "all",
        "",
      );

      await client.query(listOptions);
      await client.query(detailOptions);
      await client.query(otherOptions);
      const detailObserver = new QueryObserver(client, detailOptions);
      const refresh = detailObserver.refetch();
      // The batch link sends a tick later: let the refresh be in flight on
      // its own request before the next read joins another batch.
      await vi.waitFor(() => {
        expect(fetch).toHaveBeenCalledTimes(4);
      });
      const signal = fetch.mock.calls[3]?.[1]?.signal;

      const denial = await client.query(listOptions);
      expect(denial).toMatchObject({ kind: "unavailable", error: { status } });
      expect(signal?.aborted).toBe(true);
      lateDetail.resolve(answer(record));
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
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(answer(list))
        .mockResolvedValueOnce(answer(record))
        .mockResolvedValueOnce(failure(404))
        .mockResolvedValueOnce(failure(500)),
    );
    const experiments = experimentsApi(client, API);
    const listOptions = experimentListQuery(experiments, "all", "");
    const detailOptions = experimentDetailQuery(experiments, record.id);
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
