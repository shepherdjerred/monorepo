import { describe, expect, it } from "vitest";
import { normalizeSentryEventPayload } from "#domain/envelope-normalize.ts";
import {
  computeFingerprints,
  extractIssueSummary,
} from "#domain/fingerprint.ts";
import {
  messagePattern,
  normalizeRetainedWorkerNames,
} from "#domain/message-pattern.ts";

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
    [
      "temporal/delivery-wf-retained-0b284ab5934f ran out of memory",
      "temporal/delivery-wf-retained-<id> ran out of memory",
    ],
    [
      "scout-beta-delivery-wf-retained-aaaaaaaaaaaa keeps crashing",
      "scout-beta-delivery-wf-retained-<id> keeps crashing",
    ],
    [
      "temporal/delivery-wf-retained-000000000001 was killed",
      "temporal/delivery-wf-retained-<id> was killed",
    ],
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

function prismaBunEvent(options: {
  readonly type?: string;
  readonly value: string;
  readonly tags?: Record<string, string>;
  readonly frames?: readonly Record<string, unknown>[];
}) {
  return {
    exception: {
      values: [
        {
          type: options.type ?? "PrismaClientKnownRequestError",
          value: options.value,
          stacktrace: {
            frames: options.frames ?? [
              {
                filename: "node_modules/@prisma/client/runtime/client.js",
                function: "ei",
                in_app: false,
              },
              {
                filename: "/$bunfs/root/server",
                function: "processTicksAndRejections",
                in_app: false,
              },
            ],
          },
        },
      ],
    },
    tags: options.tags ?? {},
  };
}

describe("Prisma 7 Bun zero-in-app-frame fingerprinting", () => {
  it("groups identical zero-in-app-frame DB error classes across shifting Bun frames and dynamic IDs", () => {
    const first = group(
      prismaBunEvent({
        value:
          "Database error. Code: `25006`. Message: `cannot execute INSERT in a read-only transaction`",
        tags: {
          prismaCode: "P2039",
          postgresCode: "25006",
          operation: "heartbeatBatch",
        },
        frames: [
          {
            filename: "node_modules/@prisma/client/runtime/client.js",
            function: "ei",
            in_app: false,
          },
        ],
      }),
    );
    const second = group(
      prismaBunEvent({
        value:
          "Database error. Code: `25006`. Message: `cannot execute INSERT in a read-only transaction`",
        tags: {
          prismaCode: "P2039",
          postgresCode: "25006",
          operation: "heartbeatBatch",
        },
        frames: [
          {
            filename: "/$bunfs/root/agents-server",
            function: "ti",
            in_app: false,
          },
        ],
      }),
    );
    const stackless = group(
      prismaBunEvent({
        value:
          "Database error. Code: `25006`. Message: `cannot execute INSERT in a read-only transaction`",
        tags: {
          prismaCode: "P2039",
          postgresCode: "25006",
          operation: "heartbeatBatch",
        },
        frames: [],
      }),
    );

    expect(first.fingerprint).toBe(second.fingerprint);
    expect(first.fingerprint).toBe(stackless.fingerprint);
    expect(first.previousFingerprint).toBeNull();
  });

  it("splits distinct prismaCode, postgresCode, operation, and message classes on identical runtime stacks", () => {
    const base = group(
      prismaBunEvent({
        value: "Transaction failed due to a write conflict or a deadlock",
        tags: {
          prismaCode: "P2034",
          postgresCode: "40001",
          operation: "heartbeatBatch",
        },
      }),
    ).fingerprint;

    const differentPrismaCode = group(
      prismaBunEvent({
        value: "Transaction failed due to a write conflict or a deadlock",
        tags: {
          prismaCode: "P2002",
          postgresCode: "40001",
          operation: "heartbeatBatch",
        },
      }),
    ).fingerprint;

    const differentPostgresCode = group(
      prismaBunEvent({
        value: "Transaction failed due to a write conflict or a deadlock",
        tags: {
          prismaCode: "P2034",
          postgresCode: "25006",
          operation: "heartbeatBatch",
        },
      }),
    ).fingerprint;

    const differentOperation = group(
      prismaBunEvent({
        value: "Transaction failed due to a write conflict or a deadlock",
        tags: {
          prismaCode: "P2034",
          postgresCode: "40001",
          operation: "upsertPlan",
        },
      }),
    ).fingerprint;

    const differentMessage = group(
      prismaBunEvent({
        value: "cannot execute INSERT in a read-only transaction",
        tags: {
          prismaCode: "P2034",
          postgresCode: "40001",
          operation: "heartbeatBatch",
        },
      }),
    ).fingerprint;

    expect(differentPrismaCode).not.toBe(base);
    expect(differentPostgresCode).not.toBe(base);
    expect(differentOperation).not.toBe(base);
    expect(differentMessage).not.toBe(base);
  });

  it("handles untagged zero-in-app-frame PrismaClientInitializationError cleanly", () => {
    const a = group(
      prismaBunEvent({
        type: "PrismaClientInitializationError",
        value: "Can't reach database server at `pg-rw.internal`:`5432`",
        tags: { operation: "listAgents" },
      }),
    );
    const b = group(
      prismaBunEvent({
        type: "PrismaClientInitializationError",
        value: "Can't reach database server at `pg-ro.internal`:`5432`",
        tags: { operation: "listAgents" },
        frames: [
          { filename: "/$bunfs/root/server", function: "x", in_app: false },
        ],
      }),
    );
    expect(a.fingerprint).toBe(b.fingerprint);
    expect(a.previousFingerprint).toBeNull();
  });

  it("keeps in-app frame grouping when Prisma errors include in-app frames", () => {
    const withInAppA = group(
      prismaBunEvent({
        value: "write conflict A",
        tags: { prismaCode: "P2034", operation: "heartbeatBatch" },
        frames: [
          {
            filename: "packages/agents/src/infrastructure/prisma-repository.ts",
            function: "heartbeatBatch",
            in_app: true,
          },
          {
            filename: "node_modules/@prisma/client/runtime/client.js",
            function: "ei",
            in_app: false,
          },
        ],
      }),
    );
    const withInAppB = group(
      prismaBunEvent({
        value: "write conflict B",
        tags: { prismaCode: "P2002", operation: "otherOp" },
        frames: [
          {
            filename: "packages/agents/src/infrastructure/prisma-repository.ts",
            function: "heartbeatBatch",
            in_app: true,
          },
        ],
      }),
    );
    expect(withInAppA.fingerprint).toBe(withInAppB.fingerprint);
  });
});

describe("retained workflow worker normalization", () => {
  it("normalizes delivery-wf-retained-<hex> names across ContainerFault fingerprints and titles", () => {
    const workers = [
      "delivery-wf-retained-0b284ab5934f",
      "delivery-wf-retained-cc39fe6dcb6a",
      "delivery-wf-retained-aaaaaaaaaaaa",
      "delivery-wf-retained-000000000001",
    ];
    const events = workers.map((container) =>
      normalizeSentryEventPayload({
        exception: {
          values: [
            {
              type: "ContainerFault",
              value: `temporal/${container} ran out of memory`,
            },
          ],
        },
        tags: {
          component: "container-fault-watch",
          operation: "OOMKilled",
          namespace: "temporal",
          container,
        },
        fingerprint: ["container-fault", "temporal", container, "OOMKilled"],
      }),
    );

    const fingerprints = events.map(
      (event) => computeFingerprints(event).fingerprint,
    );
    expect(new Set(fingerprints).size).toBe(1);

    for (const event of events) {
      expect(extractIssueSummary(event)).toEqual({
        type: "ContainerFault",
        value: "temporal/delivery-wf-retained-<id> ran out of memory",
        transaction: "",
        level: "error",
      });
    }

    const otherReason = computeFingerprints(
      normalizeSentryEventPayload({
        exception: {
          values: [
            {
              type: "ContainerFault",
              value:
                "temporal/delivery-wf-retained-0b284ab5934f keeps crashing",
            },
          ],
        },
        fingerprint: [
          "container-fault",
          "temporal",
          "delivery-wf-retained-0b284ab5934f",
          "CrashLoopBackOff",
        ],
      }),
    ).fingerprint;
    expect(otherReason).not.toBe(fingerprints[0]);

    const otherNamespace = computeFingerprints(
      normalizeSentryEventPayload({
        exception: {
          values: [
            {
              type: "ContainerFault",
              value:
                "scout-beta/delivery-wf-retained-0b284ab5934f ran out of memory",
            },
          ],
        },
        fingerprint: [
          "container-fault",
          "scout-beta",
          "delivery-wf-retained-0b284ab5934f",
          "OOMKilled",
        ],
      }),
    ).fingerprint;
    expect(otherNamespace).not.toBe(fingerprints[0]);
  });

  it("normalizes prefixed retained worker deployment names idempotently", () => {
    const normalized = normalizeRetainedWorkerNames(
      "scout-beta-delivery-wf-retained-0b284ab5934f-5696c57dd9-7qwjv",
    );
    expect(normalized).toBe(
      "scout-beta-delivery-wf-retained-<id>-5696c57dd9-7qwjv",
    );
    expect(normalizeRetainedWorkerNames(normalized)).toBe(normalized);
  });
});
