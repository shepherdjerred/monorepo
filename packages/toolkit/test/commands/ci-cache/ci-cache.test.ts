import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { z } from "zod";

const TOOLKIT_BIN = fileURLToPath(
  new URL("../../../src/index.ts", import.meta.url),
);

const PurgeBodySchema = z.object({
  namespace: z.string(),
  dryRun: z.boolean(),
  confirmNamespace: z.string().optional(),
  batchSize: z.number().int().positive().optional(),
});

const TURBO_NS = {
  namespace: "turbo:monorepo",
  protocol: "turbo",
  entries: 120,
  storedBytes: 536_870_912,
  ttlSeconds: 1_209_600,
  hits24h: 90,
  misses24h: 10,
  hitRate24h: 0.9,
  bytesServed24h: 268_435_456,
  evictions24h: 2,
  lastAccessedAt: 1_798_560_000,
};

const GRADLE_NS = {
  namespace: "gradle:main",
  protocol: "gradle",
  entries: 40,
  storedBytes: 104_857_600,
  ttlSeconds: 2_592_000,
  hits24h: 15,
  misses24h: 5,
  hitRate24h: 0.75,
  bytesServed24h: 52_428_800,
  evictions24h: 0,
  lastAccessedAt: null,
};

const ENTRY_TURBO = {
  namespace: "turbo:monorepo",
  protocol: "turbo",
  key: "hash-large-turbo",
  sizeBytes: 10_485_760,
  sha256Hex: "aaaa1111",
  hasSignatureTag: true,
  durationMs: 4200,
  createdAt: 1_798_550_000,
  lastAccessedAt: 1_798_559_000,
  hitCount: 12,
};

const ENTRY_GRADLE = {
  namespace: "gradle:main",
  protocol: "gradle",
  key: "gradle-task-key",
  sizeBytes: 2_097_152,
  sha256Hex: "bbbb2222",
  hasSignatureTag: false,
  durationMs: null,
  createdAt: 1_798_555_000,
  lastAccessedAt: 1_798_560_100,
  hitCount: 3,
};

const SUMMARY_PAYLOAD = {
  generatedAt: 1_798_560_200_000,
  quotaBytes: 1_099_511_627_776,
  highWatermarkBytes: 912_680_550_400,
  lowWatermarkBytes: 837_518_622_720,
  totalStoredBytes: 641_728_512,
  totalEntries: 160,
  window24h: {
    hits: 105,
    misses: 15,
    hitRate: 0.875,
    bytesServed: 320_864_256,
    bytesIngested: 64_000_000,
    puts: 20,
    evictions: 2,
  },
  namespaces: [TURBO_NS, GRADLE_NS],
  largestEntries: [ENTRY_TURBO, ENTRY_GRADLE],
  recentEntries: [ENTRY_GRADLE, ENTRY_TURBO],
};

async function invokeCiCacheCli(
  argv: readonly string[],
  options?: { origin?: string; env?: Record<string, string | undefined> },
): Promise<{ code: number; stdout: string; stderr: string }> {
  const cmd = ["bun", TOOLKIT_BIN, "ci-cache", ...argv];
  if (options?.origin !== undefined) cmd.push("--url", options.origin);
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries({
    ...Bun.env,
    TURBO_TOKEN: undefined,
    CI_CACHE_URL: undefined,
    ...options?.env,
  })) {
    if (v !== undefined) env[k] = v;
  }
  const proc = Bun.spawn(cmd, {
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const outText = new Response(proc.stdout).text();
  const errText = new Response(proc.stderr).text();
  return {
    code: await proc.exited,
    stdout: await outText,
    stderr: await errText,
  };
}

async function withMockServer(
  handler: (req: Request) => Response | Promise<Response>,
  run: (origin: string) => Promise<void>,
): Promise<void> {
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: handler });
  try {
    await run(server.url.origin);
  } finally {
    await server.stop(true);
  }
}

describe("toolkit ci-cache reads", () => {
  test("prints help for --help", async () => {
    const res = await invokeCiCacheCli(["--help"]);
    expect(res.code).toBe(0);
    expect(res.stdout).toContain("toolkit ci-cache summary");
    expect(res.stdout).toContain("toolkit ci-cache namespaces");
    expect(res.stdout).toContain("toolkit ci-cache entries");
    expect(res.stdout).toContain("toolkit ci-cache purge");
  });

  test("summary and namespaces render JSON and text output", async () => {
    const seenPaths: string[] = [];
    await withMockServer(
      (req) => {
        seenPaths.push(new URL(req.url).pathname);
        return Response.json(SUMMARY_PAYLOAD);
      },
      async (origin) => {
        const sumJson = await invokeCiCacheCli(["summary", "--json"], {
          origin,
        });
        expect(sumJson).toMatchObject({ code: 0, stderr: "" });
        expect(JSON.parse(sumJson.stdout)).toEqual(SUMMARY_PAYLOAD);

        const sumText = await invokeCiCacheCli(["summary"], { origin });
        expect(sumText.code).toBe(0);
        expect(sumText.stdout).toContain("Entries: 160");
        expect(sumText.stdout).toContain("hitRate=87.5%");

        const nsJson = await invokeCiCacheCli(["namespaces", "--json"], {
          origin,
        });
        expect(nsJson).toMatchObject({ code: 0, stderr: "" });
        expect(JSON.parse(nsJson.stdout)).toEqual(SUMMARY_PAYLOAD.namespaces);

        const nsText = await invokeCiCacheCli(["namespaces"], { origin });
        expect(nsText.code).toBe(0);
        expect(nsText.stdout).toContain(
          "turbo:monorepo [turbo] entries=120 stored=512.0 MiB ttl=14d",
        );
        expect(nsText.stdout).toContain("lastAccess=never");
        expect(seenPaths).toEqual([
          "/api/summary",
          "/api/summary",
          "/api/summary",
          "/api/summary",
        ]);
      },
    );
  });

  test("entries supports --sort, --namespace, and --limit", async () => {
    await withMockServer(
      () => Response.json(SUMMARY_PAYLOAD),
      async (origin) => {
        const recent = await invokeCiCacheCli(
          ["entries", "--sort", "recent", "--limit", "1", "--json"],
          { origin },
        );
        expect(recent).toMatchObject({ code: 0, stderr: "" });
        expect(JSON.parse(recent.stdout)).toEqual([ENTRY_GRADLE]);

        const filtered = await invokeCiCacheCli(
          ["entries", "--namespace", "turbo:monorepo"],
          { origin },
        );
        expect(filtered.code).toBe(0);
        expect(filtered.stdout).toContain(
          "turbo:monorepo hash-large-turbo [turbo]",
        );
        expect(filtered.stdout).not.toContain("gradle-task-key");

        const badSort = await invokeCiCacheCli(["entries", "--sort", "size"], {
          origin,
        });
        expect(badSort.code).toBe(1);
        expect(badSort.stderr).toContain('Invalid --sort value "size"');
      },
    );
  });
});

describe("toolkit ci-cache purge", () => {
  test("rejects wildcards, missing confirm-namespace, and missing token before network call", async () => {
    let calls = 0;
    await withMockServer(
      () => {
        calls += 1;
        return Response.json({});
      },
      async (origin) => {
        const authEnv = { TURBO_TOKEN: "secret-turbo-token" };
        for (const badNs of ["*", "turbo:*", "all", "ALL", "../escape"]) {
          const res = await invokeCiCacheCli(["purge", badNs], {
            origin,
            env: authEnv,
          });
          expect(res.code).toBe(1);
          expect(res.stderr).toContain("Invalid purge namespace");
        }
        const noConfirm = await invokeCiCacheCli(
          ["purge", "turbo:monorepo", "--execute"],
          { origin, env: authEnv },
        );
        expect(noConfirm.code).toBe(1);
        expect(noConfirm.stderr).toContain(
          "--confirm-namespace turbo:monorepo",
        );

        const mismatch = await invokeCiCacheCli(
          [
            "purge",
            "turbo:monorepo",
            "--execute",
            "--confirm-namespace",
            "gradle:main",
          ],
          { origin, env: authEnv },
        );
        expect(mismatch.code).toBe(1);
        expect(mismatch.stderr).toContain("--confirm-namespace turbo:monorepo");

        const noToken = await invokeCiCacheCli(["purge", "turbo:monorepo"], {
          origin,
        });
        expect(noToken.code).toBe(1);
        expect(noToken.stderr).toContain("TURBO_TOKEN is required");
        expect(calls).toBe(0);
      },
    );
  });

  test("defaults to dryRun: true, executes with --execute --confirm-namespace, and surfaces errors", async () => {
    const requests: { path: string; auth: string | null; body: unknown }[] = [];
    await withMockServer(
      async (req) => {
        if (req.headers.get("authorization") !== "Bearer secret-turbo-token") {
          return Response.json({ error: "unauthorized" }, { status: 401 });
        }
        const raw: unknown = await req.json();
        requests.push({
          path: new URL(req.url).pathname,
          auth: req.headers.get("authorization"),
          body: raw,
        });
        const parsed = PurgeBodySchema.parse(raw);
        return Response.json({
          namespace: parsed.namespace,
          dryRun: parsed.dryRun,
          batchSize: parsed.batchSize ?? 500,
          matchedEntries: 12,
          matchedBytes: 4096,
          deletedEntries: parsed.dryRun ? 0 : 12,
          deletedBytes: parsed.dryRun ? 0 : 4096,
          remainingEntries: parsed.dryRun ? 12 : 0,
          hasMore: false,
          sampleKeys: ["hash-1", "hash-2"],
        });
      },
      async (origin) => {
        const authEnv = { TURBO_TOKEN: "secret-turbo-token" };
        const dryRun = await invokeCiCacheCli(["purge", "turbo:monorepo"], {
          origin,
          env: authEnv,
        });
        expect(dryRun.code).toBe(0);
        expect(dryRun.stdout).toContain("[DRY-RUN] namespace=turbo:monorepo");
        expect(dryRun.stdout).toContain("sampleKeys=hash-1, hash-2");

        const executed = await invokeCiCacheCli(
          [
            "purge",
            "turbo:monorepo",
            "--batch-size",
            "250",
            "--execute",
            "--confirm-namespace",
            "turbo:monorepo",
            "--json",
          ],
          { origin, env: authEnv },
        );
        expect(executed).toMatchObject({ code: 0, stderr: "" });
        expect(JSON.parse(executed.stdout)).toMatchObject({
          namespace: "turbo:monorepo",
          dryRun: false,
          batchSize: 250,
          deletedEntries: 12,
          remainingEntries: 0,
        });

        const unauth = await invokeCiCacheCli(["purge", "turbo:monorepo"], {
          origin,
          env: { TURBO_TOKEN: "wrong-token" },
        });
        expect(unauth.code).toBe(1);
        expect(unauth.stderr).toContain(
          "CI Cache API returned 401: unauthorized",
        );

        expect(requests).toEqual([
          {
            path: "/api/admin/purge",
            auth: "Bearer secret-turbo-token",
            body: { namespace: "turbo:monorepo", dryRun: true },
          },
          {
            path: "/api/admin/purge",
            auth: "Bearer secret-turbo-token",
            body: {
              namespace: "turbo:monorepo",
              dryRun: false,
              confirmNamespace: "turbo:monorepo",
              batchSize: 250,
            },
          },
        ]);
      },
    );
  });
});
