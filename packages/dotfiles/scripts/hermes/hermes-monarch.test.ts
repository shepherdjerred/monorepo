import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { z } from "zod";

const dotfilesRoot = path.resolve(import.meta.dir, "../..");
const monarchCli = path.join(
  dotfilesRoot,
  "private_dot_hermes",
  "bin",
  "executable_monarch.py",
);
const monarchSymlink = path.join(
  dotfilesRoot,
  "private_dot_hermes",
  "bin",
  "symlink_monarch",
);
const python = process.platform === "darwin" ? "/usr/bin/python3" : "python3";
const pythonAvailable =
  Bun.spawnSync([python, "-c", "import sys"], {
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  }).exitCode === 0;

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

function sha256(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

const TX_CSV = "Date,Merchant,Amount\n2026-12-21,Coffee,-5.50\n";
const BAL_CSV = "Date,Balance,Account\n2026-12-21,1234.56,Checking\n";
const ZST_PLACEHOLDER = "fake-zst-bytes";

function buildManifest(snapshotId = "2026-12-22", corruptTxSha = false) {
  const prefix = `snapshots/${snapshotId}/`;
  return {
    schemaVersion: 1,
    snapshotId,
    manifestKey: `${prefix}manifest.json`,
    exportedAt: "2026-12-22T13:00:00.000Z",
    lastVerifiedAt: "2026-12-22T13:05:00.000Z",
    contentDigest: sha256("digest"),
    accountCount: 1,
    transactionCount: 1,
    balanceRowCount: 1,
    sessionExpiresAt: 1_800_000_000,
    artifacts: {
      transactionsCsv: {
        key: `${prefix}transactions.csv`,
        sha256: corruptTxSha ? "0".repeat(64) : sha256(TX_CSV),
        bytes: Buffer.byteLength(TX_CSV),
        contentType: "text/csv; charset=utf-8",
      },
      accountBalancesCsv: {
        key: `${prefix}account-balances.csv`,
        sha256: sha256(BAL_CSV),
        bytes: Buffer.byteLength(BAL_CSV),
        contentType: "text/csv; charset=utf-8",
      },
      transactionsJsonZst: {
        key: `${prefix}transactions.json.zst`,
        sha256: sha256(ZST_PLACEHOLDER),
        bytes: Buffer.byteLength(ZST_PLACEHOLDER),
        contentType: "application/zstd",
      },
      accountBalancesJsonZst: {
        key: `${prefix}account-balances.json.zst`,
        sha256: sha256(ZST_PLACEHOLDER),
        bytes: Buffer.byteLength(ZST_PLACEHOLDER),
        contentType: "application/zstd",
      },
      accountsJsonZst: {
        key: `${prefix}accounts.json.zst`,
        sha256: sha256(ZST_PLACEHOLDER),
        bytes: Buffer.byteLength(ZST_PLACEHOLDER),
        contentType: "application/zstd",
      },
    },
  };
}

const DownloadResultSchema = z.object({
  snapshot_id: z.string(),
  dir: z.string(),
  transactions_csv: z.string(),
  account_balances_csv: z.string(),
  manifest_json: z.string(),
  files: z.array(
    z.object({
      filename: z.string(),
      skipped: z.boolean(),
    }),
  ),
});

describe("hermes monarch personal-data CLI", () => {
  test("symlink_monarch targets monarch.py for chezmoi", async () => {
    const target = await readFile(monarchSymlink, "utf8");
    expect(target.trim()).toBe("monarch.py");
  });

  test.skipIf(!pythonAvailable)(
    "signs SigV4 requests, lists snapshots, downloads verified CSVs, caches, cats, and rejects corrupt bytes",
    async () => {
      const workDir = await mkdtemp(path.join(tmpdir(), "hermes-monarch-"));
      tempDirs.push(workDir);

      const seenAuthHeaders: string[] = [];
      const seenPaths: string[] = [];
      let corruptMode = false;

      const server = Bun.serve({
        port: 0,
        fetch(request) {
          const url = new URL(request.url);
          const auth = request.headers.get("authorization") ?? "";
          seenAuthHeaders.push(auth);
          seenPaths.push(url.pathname + url.search);

          if (!auth.startsWith("AWS4-HMAC-SHA256 Credential=test-access/")) {
            return new Response("Forbidden", { status: 403 });
          }

          if (
            url.pathname === "/monarch-exports" &&
            url.searchParams.get("list-type") === "2"
          ) {
            const xml = [
              '<?xml version="1.0" encoding="UTF-8"?>',
              '<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">',
              "  <IsTruncated>false</IsTruncated>",
              "  <CommonPrefixes><Prefix>snapshots/2026-12-21/</Prefix></CommonPrefixes>",
              "  <CommonPrefixes><Prefix>snapshots/2026-12-22/</Prefix></CommonPrefixes>",
              "</ListBucketResult>",
            ].join("\n");
            return new Response(xml, {
              headers: { "content-type": "application/xml" },
            });
          }

          const manifest = buildManifest("2026-12-22", corruptMode);
          if (
            url.pathname === "/monarch-exports/latest.json" ||
            url.pathname ===
              "/monarch-exports/snapshots/2026-12-22/manifest.json"
          ) {
            return Response.json(manifest);
          }
          if (
            url.pathname ===
            "/monarch-exports/snapshots/2026-12-22/transactions.csv"
          ) {
            return new Response(TX_CSV, {
              headers: { "content-type": "text/csv; charset=utf-8" },
            });
          }
          if (
            url.pathname ===
            "/monarch-exports/snapshots/2026-12-22/account-balances.csv"
          ) {
            return new Response(BAL_CSV, {
              headers: { "content-type": "text/csv; charset=utf-8" },
            });
          }
          if (url.pathname.endsWith(".json.zst")) {
            return new Response(ZST_PLACEHOLDER, {
              headers: { "content-type": "application/zstd" },
            });
          }
          return new Response("Not Found", { status: 404 });
        },
      });

      try {
        const envFile = path.join(workDir, "hermes.env");
        const cacheDir = path.join(workDir, "cache");
        const envPairs: readonly (readonly [string, string])[] = [
          ["MONARCH_EXPORT_S3_ACCESS_KEY_ID", "test-access"],
          ["MONARCH_EXPORT_S3_SECRET_ACCESS_KEY", "test-secret-key"],
          [
            "MONARCH_EXPORT_S3_ENDPOINT",
            `http://127.0.0.1:${String(server.port)}`,
          ],
          ["MONARCH_EXPORT_S3_BUCKET", "monarch-exports"],
          ["MONARCH_EXPORT_CACHE_DIR", cacheDir],
        ];
        await Bun.write(
          envFile,
          `${envPairs.map(([k, v]) => `${k}=${v}`).join("\n")}\n`,
        );

        const runCli = async (
          args: string[],
          extraEnv: Record<string, string> = {},
        ) => {
          const proc = Bun.spawn([python, monarchCli, ...args], {
            env: {
              PATH: Bun.env["PATH"] ?? "",
              HOME: workDir,
              USERPROFILE: workDir,
              HERMES_ENV_FILE: envFile,
              ...extraEnv,
            },
            stdout: "pipe",
            stderr: "pipe",
            windowsHide: true,
          });
          const [exitCode, stdout, stderr] = await Promise.all([
            proc.exited,
            new Response(proc.stdout).text(),
            new Response(proc.stderr).text(),
          ]);
          return { exitCode, stdout, stderr };
        };

        // 1. status --json
        const statusRes = await runCli(["--json", "status"]);
        expect(statusRes.exitCode, statusRes.stderr).toBe(0);
        expect(JSON.parse(statusRes.stdout)).toMatchObject({
          snapshotId: "2026-12-22",
          transactionCount: 1,
        });

        // 2. ls --json
        const lsRes = await runCli(["--json", "ls"]);
        expect(lsRes.exitCode, lsRes.stderr).toBe(0);
        expect(JSON.parse(lsRes.stdout)).toEqual({
          snapshots: ["2026-12-22", "2026-12-21"],
        });

        // 3. download --json (fresh)
        const dlRes = await runCli(["--json", "download"]);
        expect(dlRes.exitCode, dlRes.stderr).toBe(0);
        const dl = DownloadResultSchema.parse(JSON.parse(dlRes.stdout));
        expect(dl.snapshot_id).toBe("2026-12-22");
        expect(dl.files).toHaveLength(2);
        expect(dl.files.every((file) => !file.skipped)).toBe(true);
        expect(await readFile(dl.transactions_csv, "utf8")).toBe(TX_CSV);
        expect(await readFile(dl.account_balances_csv, "utf8")).toBe(BAL_CSV);

        // 4. second download hits verified local cache without re-fetching CSVs
        const requestsBefore = seenPaths.length;
        const cachedRes = await runCli(["--json", "download"]);
        expect(cachedRes.exitCode, cachedRes.stderr).toBe(0);
        const cached = DownloadResultSchema.parse(JSON.parse(cachedRes.stdout));
        expect(cached.files.every((file) => file.skipped)).toBe(true);
        expect(seenPaths.slice(requestsBefore)).toEqual([
          "/monarch-exports/latest.json",
        ]);

        // 5. download --all downloads all 5 artifacts
        const allRes = await runCli(["--json", "download", "--all"]);
        expect(allRes.exitCode, allRes.stderr).toBe(0);
        const all = DownloadResultSchema.parse(JSON.parse(allRes.stdout));
        expect(all.files).toHaveLength(5);

        // 6. cat transactions streams verified CSV
        const catRes = await runCli(["cat", "transactions"]);
        expect(catRes.exitCode, catRes.stderr).toBe(0);
        expect(catRes.stdout).toBe(TX_CSV);

        // 7. SHA-256 mismatch fails loudly and never writes corrupt file
        corruptMode = true;
        const badDir = path.join(workDir, "corrupt-out");
        const badRes = await runCli(["download", "--out", badDir]);
        expect(badRes.exitCode).toBe(2);
        expect(badRes.stderr).toContain("SHA-256 mismatch");
        expect(
          await Bun.file(path.join(badDir, "transactions.csv")).exists(),
        ).toBe(false);

        // 8. Missing credentials fail with actionable message
        const missingRes = await runCli(["status"], {
          HERMES_ENV_FILE: path.join(workDir, "missing.env"),
        });
        expect(missingRes.exitCode).toBe(2);
        expect(missingRes.stderr).toContain("MONARCH_EXPORT_S3_ACCESS_KEY_ID");

        expect(seenAuthHeaders.length).toBeGreaterThan(0);
      } finally {
        await server.stop(true);
      }
    },
  );
});
