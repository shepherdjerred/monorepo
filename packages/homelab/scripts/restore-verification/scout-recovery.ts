import { readdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  check,
  digest,
  erasures,
  filesIn,
  InvalidEvidence,
  readJson,
  verifyBindings,
  verifyInputs,
} from "./scout-inputs.ts";
import {
  publication,
  reference,
  summarize,
  verifyCrawl,
  verifyReports,
} from "./scout-lake.ts";

const start = z.object({ binding: digest, startedAt: z.iso.datetime() });
const first = start.extend({
  publishedAt: z.iso.datetime(),
  observedAt: z.iso.datetime(),
  accounts: z.number().int().positive(),
  matches: z.number().int().positive(),
  crawlDays: z.number().int().nonnegative().max(42),
});
const Action = z.enum(["start", "first", "verify", "reference"]);
const Stage = z.enum(["prod", "beta"]);

async function checkClaim(claim: string): Promise<void> {
  const files = await filesIn(claim);
  check(
    !files.some((file) => /\.sqlite|\.db(?:$|[-.])/iu.test(file)),
    "Legacy database files on lake claim",
  );
}

function checkTiming(observed: z.infer<typeof first>, final: string) {
  const started = Date.parse(observed.startedAt);
  const firstTime = Date.parse(observed.publishedAt);
  const last = Date.parse(final);
  check(
    started <= firstTime &&
      firstTime <= Date.parse(observed.observedAt) &&
      firstTime <= last &&
      Date.parse(observed.observedAt) <= Date.now() &&
      last <= Date.now() &&
      firstTime - started < 75 * 60_000,
    "Invalid first publish or rebuild timeout",
  );
  return {
    firstPublishMs: firstTime - started,
    finalPublishMs: last - started,
  };
}

export async function scoutRecovery(
  stage: z.infer<typeof Stage>,
  directory: string,
  action: z.infer<typeof Action>,
) {
  if (action === "reference") {
    const source = await publication(path.join(directory, "reference-lake"));
    const erased = await readJson(directory, "erased.json", erasures);
    check(erased.namespace === `scout-${stage}`, "Reference stage mismatch");
    return summarize(erased.namespace, source, erased.hashes);
  }
  const { binding, namespace, point, b2ManifestSha256, restoredAt } =
    await verifyBindings(directory, stage);
  const claim = path.join(directory, "claim");
  if (action === "start") {
    const entries = await readdir(claim);
    check(entries.length === 0, "Rebuild must start with an empty claim");
    check(
      Date.parse(restoredAt) <= Date.now(),
      "Future PostgreSQL restore timestamp",
    );
    return { binding, startedAt: new Date().toISOString() };
  }
  const initial = await readJson(directory, "start.json", start);
  check(
    initial.binding === binding &&
      Date.parse(restoredAt) <= Date.parse(initial.startedAt),
    "Recovery inputs or mount changed since empty claim observation",
  );
  await checkClaim(claim);
  const lake = path.join(claim, "report-lake");
  const current = await publication(lake);
  const { summary, ledger } = current;
  check(
    summary.tier === "rebuild" &&
      Number(summary.buildId.split("-")[0]) >= Date.parse(initial.startedAt),
    "Expected a fresh rebuild on the empty claim",
  );
  if (action === "first") {
    const observed = first.parse({
      ...initial,
      publishedAt: summary.builtAt,
      observedAt: new Date().toISOString(),
      matches: summary.matchRows,
      accounts: summary.accountRows,
      crawlDays: Object.keys(ledger.days).length,
    });
    checkTiming(observed, summary.builtAt);
    return observed;
  }
  const observed = await readJson(directory, "first.json", first);
  check(
    observed.binding === binding && observed.startedAt === initial.startedAt,
    "Mismatched first publication",
  );
  const elapsed = checkTiming(observed, summary.builtAt);
  const pg = await verifyInputs(directory, point, initial.startedAt);
  const days = verifyCrawl(ledger.days, pg.ledger);
  check(
    observed.accounts === pg.accounts && observed.crawlDays <= days,
    "First publication does not match recovered state",
  );
  const expected = await readJson(directory, "reference.json", reference);
  const recovered = await summarize(namespace, current, pg.erased);
  verifyReports(expected, recovered, pg.accounts);
  const end = await publication(lake);
  check(
    end.summary.buildId === summary.buildId,
    "Published build changed during verification",
  );
  return {
    namespace,
    postgresBackup: point.backupName,
    b2ManifestSha256,
    verifiedAt: new Date().toISOString(),
    results: {
      ...elapsed,
      objectsVerified: pg.objects,
      postgresAccounts: pg.accounts,
      crawlWindowDays: 42,
      firstCrawlDays: observed.crawlDays,
      completedCrawlDays: days,
      segments: pg.ledger.size,
      missingSegments: 0,
      tablesMatched: recovered.tables.length,
      erasuresChecked: pg.erased.length,
      erasedRows: 0,
      legacySqliteFiles: 0,
    },
  };
}

if (import.meta.main) {
  try {
    const [stage, directory, action] = z
      .tuple([Stage, z.string().min(1), Action.default("verify")])
      .parse([Bun.argv[2], Bun.argv[3], Bun.argv[4]]);
    console.log(
      JSON.stringify(
        await scoutRecovery(stage, path.resolve(directory), action),
      ),
    );
  } catch (error) {
    // Validation failures and process errors can include private keys, paths or data.
    console.error(
      error instanceof InvalidEvidence
        ? error.message
        : "Scout recovery evidence could not be read or validated",
    );
    process.exitCode = 1;
  }
}
