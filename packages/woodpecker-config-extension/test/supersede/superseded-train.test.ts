import { describe, expect, test } from "vitest";
import {
  cancelSupersededTrain,
  mergeTrainIdFromRef,
} from "#src/supersede/superseded-train.ts";
import type { FetchLike } from "#src/http.ts";

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);

type Entry = {
  number: number;
  commit: string;
  ref: string;
  branch: string;
  event: string;
  status: string;
};

function makeEntry(overrides: Partial<Entry> = {}): Entry {
  return {
    number: 29_844,
    commit: SHA_A,
    ref: "refs/heads/merge-train/MT-18-a1",
    branch: "merge-train/MT-18-a1",
    event: "push",
    status: "running",
    ...overrides,
  };
}

function createHarness(
  entries: Entry[],
  mutate?: (entry: Entry) => Entry,
  cancelStatus = 204,
) {
  const calls: { url: URL; method: string }[] = [];
  const fetchImpl: FetchLike = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    calls.push({ url, method: init?.method ?? "GET" });
    if (url.pathname.endsWith("/cancel")) {
      return new Response(null, { status: cancelStatus });
    }
    const number = /\/pipelines\/(\d+)$/u.exec(url.pathname)?.[1];
    if (number !== undefined) {
      const entry = entries.find((item) => item.number === Number(number));
      if (entry === undefined) throw new Error("unexpected detail request");
      return Response.json(mutate?.(entry) ?? entry);
    }
    return Response.json(entries);
  };
  return {
    options: {
      baseUrl: "https://woodpecker.example.com",
      token: "test",
      fetchImpl,
    },
    calls,
  };
}

describe("merge train supersession", () => {
  test("extracts train id only from merge-train attempt refs", () => {
    expect(mergeTrainIdFromRef("refs/heads/merge-train/MT-18-a1")).toBe(
      "MT-18",
    );
    expect(mergeTrainIdFromRef("refs/heads/merge-train/MT-42-a3")).toBe(
      "MT-42",
    );
    expect(mergeTrainIdFromRef("refs/heads/main")).toBeUndefined();
    expect(mergeTrainIdFromRef("refs/pull/42/merge")).toBeUndefined();
  });

  test("cancels older active runs for the same train across force-pushes and attempts without touching other trains", async () => {
    const { options, calls } = createHarness([
      makeEntry({ number: 29_844, ref: "refs/heads/merge-train/MT-18-a1" }),
      makeEntry({
        number: 29_843,
        ref: "refs/heads/merge-train/MT-18-a1",
        status: "pending",
      }),
      makeEntry({ number: 29_842, ref: "refs/heads/merge-train/MT-17-a2" }),
      makeEntry({ number: 29_841, ref: "refs/heads/merge-train/MT-180-a1" }),
      makeEntry({
        number: 29_840,
        ref: "refs/heads/merge-train/MT-18-a1",
        status: "success",
      }),
      makeEntry({ number: 29_846, ref: "refs/heads/merge-train/MT-18-a2" }),
    ]);

    const canceled = await cancelSupersededTrain(
      1,
      {
        number: 29_845,
        ref: "refs/heads/merge-train/MT-18-a2",
        event: "push",
      },
      options,
    );

    expect(canceled).toEqual([29_843, 29_844]);
    expect(
      calls
        .filter((call) => call.method === "POST")
        .map((call) => call.url.pathname),
    ).toEqual([
      "/api/repos/1/pipelines/29843/cancel",
      "/api/repos/1/pipelines/29844/cancel",
    ]);
  });

  test("ignores non-train refs and non-push events", async () => {
    const { options, calls } = createHarness([makeEntry()]);
    expect(
      await cancelSupersededTrain(
        1,
        { number: 29_845, ref: "refs/heads/main", event: "push" },
        options,
      ),
    ).toEqual([]);
    expect(
      await cancelSupersededTrain(
        1,
        {
          number: 29_845,
          ref: "refs/heads/merge-train/MT-18-a1",
          event: "manual",
        },
        options,
      ),
    ).toEqual([]);
    expect(calls).toEqual([]);
  });

  test("revalidates status and handles completed cancel races", async () => {
    let reads = 0;
    const raced = createHarness(
      [makeEntry({ commit: SHA_B })],
      (entry) => ({
        ...entry,
        status: ++reads === 1 ? "running" : "success",
      }),
      400,
    );
    expect(
      await cancelSupersededTrain(
        1,
        {
          number: 29_845,
          ref: "refs/heads/merge-train/MT-18-a1",
          event: "push",
        },
        raced.options,
      ),
    ).toEqual([]);
  });

  test("continues canceling remaining candidates when one fails and reports AggregateError", async () => {
    const entries = [
      makeEntry({ number: 29_843, ref: "refs/heads/merge-train/MT-18-a1" }),
      makeEntry({ number: 29_844, ref: "refs/heads/merge-train/MT-18-a1" }),
    ];
    const canceledPaths: string[] = [];
    const fetchImpl: FetchLike = async (input) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.pathname === "/api/repos/1/pipelines/29843/cancel") {
        return new Response(null, { status: 500 });
      }
      if (url.pathname === "/api/repos/1/pipelines/29844/cancel") {
        canceledPaths.push(url.pathname);
        return new Response(null, { status: 204 });
      }
      const number = /\/pipelines\/(\d+)$/u.exec(url.pathname)?.[1];
      if (number !== undefined) {
        const entry = entries.find((item) => item.number === Number(number));
        if (entry !== undefined) return Response.json(entry);
      }
      return Response.json(entries);
    };

    await expect(
      cancelSupersededTrain(
        1,
        {
          number: 29_845,
          ref: "refs/heads/merge-train/MT-18-a2",
          event: "push",
        },
        {
          baseUrl: "https://woodpecker.example.com",
          token: "test",
          fetchImpl,
        },
      ),
    ).rejects.toBeInstanceOf(AggregateError);
    expect(canceledPaths).toEqual(["/api/repos/1/pipelines/29844/cancel"]);
  });
});
