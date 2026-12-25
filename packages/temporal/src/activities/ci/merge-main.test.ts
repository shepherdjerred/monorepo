import { expect, test, vi } from "vitest";
import { observeMergeMain } from "./merge-main.ts";

const tip = "b".repeat(40);
const previous = "a".repeat(40);
const newer = "c".repeat(40);
const commits = [previous, tip];
function run(number: number, status = "success", commit = tip) {
  return {
    number,
    event: "push",
    branch: "main",
    ref: "refs/heads/main",
    status,
    commit,
    message: "batch",
    started: 0,
    finished: 2,
    created: 1,
    author: "merger[bot]",
    forge_url: "",
    workflows: ["verify", "delivery-publish"].map((name, index) => ({
      pid: index + 1,
      name,
      state: status,
    })),
  };
}
const url = (number: number) =>
  "https://woodpecker.sjer.red/repos/1/pipeline/" + String(number);
const base = {
  commits,
  signal: new AbortController().signal,
  token: "test-ci",
};
function inspect(runs: ReturnType<typeof run>[], expired = false) {
  const request = vi.fn(async (endpoint: string) => {
    if (endpoint.includes("?")) return Response.json(runs);
    return Response.json(
      runs.find((item) => endpoint.endsWith("/" + String(item.number))),
    );
  });
  return observeMergeMain({
    ...base,
    request,
    landedAt: new Date(expired ? 0 : Date.now()).toISOString(),
  });
}

test("only an exact tip push with successful verification and registration qualifies", async () => {
  const matching = run(2);
  const result = await inspect([
    run(1, "success", previous),
    matching,
    matching,
    run(3, "success", newer),
    { ...run(4), event: "pull_request" },
    { ...run(5), ref: "refs/heads/other" },
  ]);
  expect(result).toMatchObject({
    kind: "merged",
    commits,
    mainPipeline: {
      status: "success",
      id: 2,
      url: url(2),
      duplicateCount: 0,
      urls: [url(2)],
    },
  });
  const unregistered = { ...run(2), workflows: run(2).workflows.slice(0, 1) };
  expect(await inspect([unregistered])).toMatchObject({
    mainPipeline: { status: "failed" },
  });
});

test("duplicate webhooks with competing publications are ambiguous in either order", async () => {
  for (const runs of [
    [run(3), run(4)],
    [run(4), run(3)],
    [run(3), { ...run(4, "canceled"), started: 1 }],
  ]) {
    expect(await inspect(runs)).toMatchObject({
      kind: "merged",
      mainPipeline: {
        status: "ambiguous",
        duplicateCount: 1,
        urls: [url(3), url(4)],
      },
    });
  }
});

test("a canceled duplicate that never started cannot mask the physical count", async () => {
  expect(await inspect([run(4, "canceled"), run(3)])).toMatchObject({
    kind: "merged",
    mainPipeline: {
      status: "success",
      id: 3,
      duplicateCount: 1,
      urls: [url(3), url(4)],
    },
  });
  expect(await inspect([run(4, "running"), run(3)])).toMatchObject({
    kind: "landed",
    mainPipeline: { status: "pending", duplicateCount: 1 },
  });
});

test("superseding pushes never provide a green verdict for an older tip", async () => {
  expect(
    await inspect([run(3, "canceled"), run(4, "success", newer)]),
  ).toMatchObject({
    kind: "merged",
    mainPipeline: { status: "superseded", id: 3, urls: [url(3)] },
  });
  expect(
    await inspect([run(3, "failure"), run(4, "success", newer)]),
  ).toMatchObject({
    kind: "merged",
    mainPipeline: { status: "failed", id: 3 },
  });
  expect(await inspect([run(4, "success", newer)])).toMatchObject({
    kind: "landed",
    mainPipeline: { status: "pending", urls: [] },
  });
});

test("a run killed at the images lock after verify is superseded", async () => {
  const waiting = {
    ...run(3, "killed"),
    workflows: [
      { pid: 1, name: "verify", state: "success" },
      { pid: 2, name: "images", state: "killed" },
      { pid: 3, name: "delivery-publish", state: "killed" },
    ],
  };
  expect(await inspect([waiting, run(4, "running", newer)])).toMatchObject({
    kind: "merged",
    mainPipeline: { status: "superseded", id: 3 },
  });
});

test("missing, stalled, and unavailable provider proofs end without undoing landing", async () => {
  for (const result of [
    await inspect([], true),
    await inspect([run(2, "running")], true),
    await observeMergeMain({
      ...base,
      landedAt: new Date(0).toISOString(),
      request: async () => new Response(null, { status: 503 }),
    }),
  ])
    expect(result).toMatchObject({
      kind: "merged",
      commits,
      mainPipeline: { status: "missing" },
    });
});

test("a mismatched pipeline detail cannot certify the listed push", async () => {
  const result = await observeMergeMain({
    ...base,
    landedAt: new Date().toISOString(),
    request: async (endpoint) =>
      Response.json(
        endpoint.includes("?") ? [run(1)] : run(1, "success", newer),
      ),
  });
  expect(result).toMatchObject({
    kind: "merged",
    mainPipeline: { status: "ambiguous" },
  });
});

/** Serve pages the way Woodpecker does: filter by branch, then paginate. */
function history(runs: ReturnType<typeof run>[]) {
  return async (endpoint: string) => {
    const query = new URL(endpoint).searchParams;
    if (!query.has("page")) return Response.json(run(1));
    const branch = query.get("branch");
    const start = (Number(query.get("page")) - 1) * 50;
    return Response.json(
      runs
        .filter((item) => branch === null || item.branch === branch)
        .slice(start, start + 50),
    );
  };
}

test("merge-train pushes do not exhaust the main proof scan", async () => {
  const trains = Array.from({ length: 600 }, (_, index) => ({
    ...run(1000 - index, "success", previous),
    branch: "merge-train/MT-" + String(index),
    ref: "refs/heads/merge-train/MT-" + String(index),
  }));
  expect(
    await observeMergeMain({
      ...base,
      landedAt: new Date().toISOString(),
      request: history([...trains, run(1)]),
    }),
  ).toMatchObject({
    kind: "merged",
    mainPipeline: { status: "success", id: 1, url: url(1) },
  });
});

test("main history beyond the page limit stays ambiguous", async () => {
  const pushes = Array.from({ length: 501 }, (_, index) =>
    run(1000 - index, "success", previous),
  );
  expect(
    await observeMergeMain({
      ...base,
      landedAt: new Date().toISOString(),
      request: history(pushes),
    }),
  ).toMatchObject({
    kind: "merged",
    mainPipeline: {
      status: "ambiguous",
      reason:
        "Main push history exceeds the scan page limit. Inspect Woodpecker directly.",
    },
  });
});
