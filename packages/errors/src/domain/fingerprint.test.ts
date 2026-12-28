import { describe, expect, it } from "vitest";
import { normalizeSentryEventPayload } from "#domain/envelope-normalize.ts";
import { computeFingerprints } from "#domain/fingerprint.ts";
import { messagePattern } from "#domain/message-pattern.ts";

function group(payload: Record<string, unknown>) {
  return computeFingerprints(normalizeSentryEventPayload(payload));
}

function failure(value: string, operation = "syncRecords") {
  return {
    exception: { values: [{ type: "TimeoutError", value }] },
    tags: { operation },
  };
}

const explicit = (value: string, operation: string) =>
  group({ ...failure(value, operation), fingerprint: ["mine"] });

const tagged = (tags: Record<string, string>) =>
  group({ message: "No answer", tags }).fingerprint;

describe("messagePattern", () => {
  it.each([
    ["Took 15000ms, limit 1.5 s", "Took <num>ms, limit <num> s"],
    ["Pod errors-7d9f8b6c5d missing", "Pod errors-<id> missing"],
    ["Commit 08c8615 at 0x1f", "Commit <id> at <id>"],
    ["Run 01a2ad41-2fd0-7b2f-ba26-f070e358fcb7 lost", "Run <id> lost"],
    [
      `Bucket "alpha" can't hold 'b c' or \`d\``,
      "Bucket <name> can't hold <name> or <name>",
    ],
    ["AI-2400 at 2026-12-25T01:02:03Z", "AI-<num> at <ts>"],
    ["GET https://a.example/x?id=1 failed", "GET <url> failed"],
    ["Code P2028 deadbeef facade", "Code P2028 deadbeef facade"],
    ["Line one\n  line two", "Line one line two"],
  ])("reads %j as %j", (message, pattern) => {
    expect(messagePattern(message)).toBe(pattern);
  });

  it("stays fast on a long message of unmatched quotes", () => {
    const started = performance.now();
    messagePattern("\"'`a1".repeat(50_000));
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

describe("grouping events without a stack", () => {
  it("joins one failure whatever names, numbers and IDs it mentions", () => {
    expect(group(failure('Zone "a.example" took 15000 ms')).fingerprint).toBe(
      group(failure('Zone "b.example" took 300 ms')).fingerprint,
    );
  });

  it("splits by type, by operation and by what the message says", () => {
    const base = group(failure("No answer")).fingerprint;
    expect(group(failure("No answer", "readRecords")).fingerprint).not.toBe(
      base,
    );
    expect(group(failure("Refused")).fingerprint).not.toBe(base);
    expect(
      group({
        exception: { values: [{ type: "HttpError", value: "No answer" }] },
        tags: { operation: "syncRecords" },
      }).fingerprint,
    ).not.toBe(base);
  });

  it("falls back to the Activity and component tags", () => {
    expect(tagged({ activityType: "sweep" })).not.toBe(
      tagged({ activityType: "scan" }),
    );
    expect(tagged({ component: "mail" })).not.toBe(tagged({}));
  });

  it("lets an explicit SDK fingerprint win", () => {
    expect(explicit("One", "a")).toEqual(explicit("Two", "b"));
    expect(explicit("One", "a").previousFingerprint).toBeNull();
  });

  it("keeps the grouping of events that have a stack", () => {
    const { fingerprint, previousFingerprint } = group({
      exception: {
        values: [
          {
            type: "TypeError",
            value: "Bad",
            stacktrace: {
              frames: [{ filename: "src/a.ts", function: "run", in_app: true }],
            },
          },
        ],
      },
      tags: { operation: "syncRecords" },
    });
    // Recorded before events without a stack changed their grouping.
    expect(fingerprint).toBe(
      "90e084c6d9d6048d595c0331efb86c76f351378513b0c7e1e596374a489a9c30",
    );
    expect(previousFingerprint).toBeNull();
  });

  it("remembers the hash that grouped the event before", () => {
    // sha256("TimeoutError\0Took <num> ms"), as deployed before this change.
    expect(group(failure("Took 15 ms")).previousFingerprint).toBe(
      "39fb4885bc2a34588b171861df224c47dc78426b871e6eada309751b3c7da245",
    );
  });

  it("groups pre-AOT /app/packages frames and AOT repo-relative frames identically", () => {
    const preAot = group({
      exception: {
        values: [
          {
            type: "Error",
            value: "boom",
            stacktrace: {
              frames: [
                {
                  filename: "/app/packages/storm-account/src/server/index.ts",
                  function: "handleRequest",
                  in_app: true,
                },
              ],
            },
          },
        ],
      },
    });
    const aot = group({
      exception: {
        values: [
          {
            type: "Error",
            value: "boom",
            stacktrace: {
              frames: [
                {
                  filename: "packages/storm-account/src/server/index.ts",
                  function: "handleRequest",
                  in_app: true,
                },
              ],
            },
          },
        ],
      },
    });
    expect(aot.fingerprint).toBe(preAot.fingerprint);
    expect(aot.previousFingerprint).not.toBeNull();
    expect(aot.previousFingerprint).toBe(preAot.previousFingerprint);
  });
});
