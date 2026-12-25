import { expect, test } from "vitest";
import { ApplicationFailure } from "@temporalio/activity";
import { z } from "zod";
import { describeSafeCause, sanitizeSafeStack } from "./safe-cause.ts";

function thrownBy(error: Error): Error {
  return error;
}

test("names the class, code and code locations without the message", () => {
  const secret = "https://plex.example/library?X-Plex-Token=private-token";
  const cause = describeSafeCause(
    thrownBy(Object.assign(new TypeError(secret), { code: "ECONNRESET" })),
  );
  expect(cause).toMatchObject({
    errorClass: "TypeError",
    errorCode: "ECONNRESET",
    reason: "connection-reset",
  });
  expect(cause.stack[0]).toMatch(
    /\(packages\/temporal\/src\/observability\/activity-reports\/safe-cause\.test\.ts:\d+:\d+\)$/u,
  );
  expect(JSON.stringify(cause)).not.toMatch(/private|plex/u);
  expect(sanitizeSafeStack(cause.stack)).toEqual(cause.stack);
});

test("a message that imitates a stack frame is not reported as one", () => {
  const cause = describeSafeCause(
    new Error("failed\n    at private-title (/private/library.mkv:1:2)"),
  );
  expect(cause.stack.length).toBeGreaterThan(0);
  expect(JSON.stringify(cause)).not.toContain("private");
});

test("drops a stack that cannot be separated from its message", () => {
  const error = new Error("first");
  error.stack = "Error: private\n    at private (/private/library.mkv:1:2)";
  expect(describeSafeCause(error).stack).toEqual([]);
});

test("rejects classes and codes outside their closed shapes", () => {
  const error = Object.assign(new Error("private"), {
    name: "https://private.example",
    code: "token=private",
  });
  expect(describeSafeCause(error)).toMatchObject({ errorClass: "Error" });
  expect(describeSafeCause(error)).not.toHaveProperty("errorCode");
  expect(describeSafeCause("private")).toEqual({
    errorClass: "NonError",
    reason: "unknown",
    stack: [],
  });
});

test("finds a code on the cause chain and a failure type", () => {
  expect(
    describeSafeCause(
      new Error("outer", {
        cause: Object.assign(new Error("inner"), { code: "P2034" }),
      }),
    ),
  ).toMatchObject({ errorCode: "P2034", reason: "database-conflict" });
  expect(
    describeSafeCause(ApplicationFailure.create({ type: "StagingExpired" })),
  ).toMatchObject({ errorCode: "StagingExpired" });
});

test("the reporting boundary keeps only well-formed frames", () => {
  expect(
    sanitizeSafeStack([
      "persistEpisode (packages/media/src/catalog.ts:10:5)",
      "(packages/media/src/catalog.ts:11:5)",
      "fetch (https://private.example/?token=x:1:2)",
      "private message",
      7,
    ]),
  ).toEqual([
    "persistEpisode (packages/media/src/catalog.ts:10:5)",
    "(packages/media/src/catalog.ts:11:5)",
  ]);
  expect(sanitizeSafeStack("private")).toEqual([]);
});

test("names the fields a schema check rejected without values or record keys", () => {
  const Operation = z.object({
    payload: z.object({
      items: z.array(z.object({ generation: z.int() })),
      byMedia: z.record(z.string(), z.object({ size: z.int() })),
      byShortKey: z.record(z.string().max(3), z.int()),
      tagScores: z.record(z.string(), z.number()),
    }),
    kind: z.literal("scan"),
  });
  const result = Operation.safeParse({
    payload: {
      items: [{ generation: "private" }, { generation: "private" }],
      byMedia: {
        "Private Title (2020)": { size: "private" },
        "0b7e-private-id": { size: "private" },
      },
      byShortKey: { privatekey: 1 },
      tagScores: { privatetag: "private" },
    },
    kind: "private",
  });
  const cause = describeSafeCause(
    new Error("private", { cause: result.error }),
  );
  expect(cause.schemaPaths).toEqual([
    "payload.items.[].generation",
    "payload.byMedia.*.size",
    "payload.byShortKey.*",
    "payload.tagScores.*",
    "kind",
  ]);
  expect(JSON.stringify(cause)).not.toMatch(/private/iu);
  expect(describeSafeCause(new Error("private"))).not.toHaveProperty(
    "schemaPaths",
  );
});
