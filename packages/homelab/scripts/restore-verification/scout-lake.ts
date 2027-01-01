import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { check, digest, filesIn, readJson } from "./scout-inputs.ts";

const manifest = z.object({
  buildId: z.string().regex(/^\d{13}-\d+$/u),
  schemaFingerprint: z.string().min(1),
  crawlSchemaFingerprint: z.string().min(1),
  tier: z.string(),
  builtAt: z.iso.datetime(),
  matchRows: z.number().int().nonnegative(),
  accountRows: z.number().int().nonnegative(),
});
const crawl = z.object({
  crawlSchemaFingerprint: z.string().min(1),
  days: z.record(z.iso.date(), z.array(digest)),
});

export async function publication(lake: string) {
  const raw = await Bun.file(path.join(lake, "CURRENT")).text();
  const id = manifest.shape.buildId.parse(raw.trim());
  const build = path.join(lake, "builds", id);
  const summary = await readJson(build, "manifest.json", manifest);
  const ledger = await readJson(build, "crawl-manifest.json", crawl);
  check(
    summary.buildId === id &&
      ledger.crawlSchemaFingerprint === summary.crawlSchemaFingerprint,
    "CURRENT does not identify a finished build",
  );
  return { build, summary, ledger };
}

export function verifyCrawl(
  days: Record<string, string[]>,
  expected: ReadonlyMap<string, string>,
): number {
  const found = new Set<string>();
  for (const [day, hashes] of Object.entries(days)) {
    check(hashes.length > 0, "Empty day in crawl ledger");
    for (const hash of hashes) {
      check(
        expected.get(hash) === day && !found.has(hash),
        "Unexpected or duplicated crawl segment",
      );
      found.add(hash);
    }
  }
  check(found.size === expected.size, "Incomplete crawl catch-up");
  return Object.keys(days).length;
}

// Keep this list in sync with the tracked and crawl report-lake schemas.
const tables = [
  "raw_documents",
  "matches",
  "match_teams",
  "match_team_bans",
  "prematch",
  "accounts",
  "competition_rank_history",
  "timeline_events",
  "timeline_event_participants",
  "timeline_participant_frames",
  "timeline_coverage",
  "lane_results",
  "matches_crawl",
  "match_teams_crawl",
  "match_team_bans_crawl",
  "timeline_events_crawl",
  "timeline_event_participants_crawl",
  "timeline_checkpoints_crawl",
];
const players = new Set([
  "matches_crawl",
  "timeline_event_participants_crawl",
  "timeline_checkpoints_crawl",
]);
const rows = z
  .array(
    z.object({
      name: z.string(),
      total: z.number().int().nonnegative(),
      checksum: z.string().regex(/^\d+$/u),
      erased: z.literal(0),
    }),
  )
  .min(1);
export const reference = z.object({
  namespace: z.enum(["scout-prod", "scout-beta"]),
  schemaFingerprint: z.string().min(1),
  crawlSchemaFingerprint: z.string().min(1),
  tables: rows,
});

export async function summarize(
  namespace: string,
  published: Awaited<ReturnType<typeof publication>>,
  erased: string[],
) {
  const hashes = z
    .array(digest)
    .parse(erased)
    .map((hash) => `'${hash}'`)
    .join(",");
  const files = await filesIn(published.build);
  const queries = tables.flatMap((name) => {
    if (
      !files.some(
        (file) => file.startsWith(`${name}/`) && file.endsWith(".parquet"),
      )
    )
      return [];
    const violations =
      hashes !== "" && players.has(name)
        ? `count(*) FILTER (WHERE sha256(r.puuid) IN (${hashes}))`
        : "0";
    // Hash entire rows, not physical files. Compaction can reorder rows and
    // partition the same report data differently between independent builds.
    return [
      `SELECT '${name}' AS name, count(*) AS total,
      coalesce(sum(hash(r)), 0)::VARCHAR AS checksum, ${violations} AS erased
      FROM read_parquet('${name}/**/*.parquet', hive_partitioning = false) AS r`,
    ];
  });
  check(queries.length > 0, "No report tables in published build");
  const query = queries.join("\nUNION ALL\n") + "\nORDER BY name;";
  const result = Bun.spawn(
    ["duckdb", "-batch", "-json", "-init", "/dev/null", ":memory:"],
    {
      cwd: published.build,
      windowsHide: true,
      stdin: Buffer.from(query),
      stdout: "pipe",
      stderr: "ignore",
    },
  );
  const text = await new Response(result.stdout).text();
  check((await result.exited) === 0, "DuckDB report scan failed");
  const { schemaFingerprint, crawlSchemaFingerprint } = published.summary;
  return reference.parse({
    namespace,
    schemaFingerprint,
    crawlSchemaFingerprint,
    tables: rows.parse(JSON.parse(text)),
  });
}

export function verifyReports(
  expected: z.infer<typeof reference>,
  recovered: z.infer<typeof reference>,
  accounts: number,
) {
  check(
    isDeepStrictEqual(expected, recovered),
    "Report content or schema changed",
  );
  const counts = new Map(
    recovered.tables.map((item) => [item.name, item.total]),
  );
  check(
    counts.get("accounts") === accounts,
    "Account count differs from PostgreSQL",
  );
  for (const table of ["matches", "prematch", "matches_crawl"]) {
    check((counts.get(table) ?? 0) > 0, "Required report table empty");
  }
}
