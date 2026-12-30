/**
 * Fails when a tracked Prisma schema is not formatted or does not validate,
 * introduces an unindexed foreign key, leaves stale FK-index baseline entries,
 * or introduces unsafe PostgreSQL DDL in a Prisma migration (via `squawk`).
 *
 * Every `*.prisma` file outside `sandbox/` is checked with the `prisma` binary
 * installed in the package that owns it (the nearest ancestor with a
 * `package.json`), so each schema is judged by the Prisma version it ships
 * with:
 *
 *   prisma format --check --schema <schema>
 *   prisma validate --schema <schema>
 *
 * Run `bun run check-prisma-schemas`; fix formatting with `prisma format` in
 * the owning package. Use `--write-baselines` only when shrinking baselines
 * after indexing an existing FK or removing a historical migration.
 */

import path from "node:path";

import { run } from "../../lib/run.ts";
import {
  evaluateFkIndexRatchet,
  findUnindexedForeignKeys,
  FK_INDEX_BASELINE_PATH,
  formatFkIndexBaseline,
  isPostgresqlSchema,
  parseFkIndexBaseline,
} from "./fk-index-ratchet.ts";
import {
  evaluateSquawkRatchet,
  formatSquawkBaseline,
  parseSquawkBaseline,
  runSquawk,
  selectPostgresMigrations,
  SQUAWK_BASELINE_PATH,
  summarizeSquawkFindings,
} from "./squawk-ratchet.ts";

const CONCURRENCY = 6;

export type PrismaCheckFailure = {
  schema: string;
  command: string;
  output: string;
};

/** Tracked Prisma schemas that are first-party (the sandbox holds experiments). */
export function selectSchemas(trackedPaths: readonly string[]): string[] {
  return trackedPaths
    .filter(
      (tracked) =>
        tracked.endsWith(".prisma") && !tracked.startsWith("sandbox/"),
    )
    .toSorted();
}

/** The nearest ancestor directory of `schema` that has a `package.json`. */
export async function owningPackage(
  root: string,
  schema: string,
): Promise<string> {
  let directory = path.dirname(path.resolve(root, schema));
  for (;;) {
    if (await Bun.file(path.join(directory, "package.json")).exists()) {
      return directory;
    }
    const parent = path.dirname(directory);
    if (parent === directory || !directory.startsWith(path.resolve(root))) {
      throw new Error(`${schema} is not inside a package with a package.json`);
    }
    directory = parent;
  }
}

/** The `prisma` binary the owning package installed. Missing means `bun install` did not run. */
export async function prismaBinary(
  owner: string,
  platform: NodeJS.Platform = process.platform,
): Promise<string> {
  const name = platform === "win32" ? "prisma.exe" : "prisma";
  const binary = path.join(owner, "node_modules", ".bin", name);
  if (!(await Bun.file(binary).exists())) {
    throw new Error(
      `${binary} is missing: run \`bun install --frozen-lockfile\`; the package must depend on prisma`,
    );
  }
  return binary;
}

async function runPrisma(
  owner: string,
  schemaFromOwner: string,
  subcommand: readonly string[],
): Promise<{ exitCode: number; output: string }> {
  const binary = await prismaBinary(owner);
  const proc = Bun.spawn([binary, ...subcommand, "--schema", schemaFromOwner], {
    cwd: owner,
    windowsHide: true,
    env: {
      ...Bun.env,
      CHECKPOINT_DISABLE: "1",
      PRISMA_HIDE_UPDATE_MESSAGE: "1",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, output: `${stdout}${stderr}`.trim() };
}

async function checkSchema(
  root: string,
  schema: string,
): Promise<PrismaCheckFailure[]> {
  const owner = await owningPackage(root, schema);
  // A tracked filename can start with a dash. Prefix it to avoid flag parsing.
  const schemaFromOwner = `.${path.sep}${path.relative(owner, path.resolve(root, schema))}`;
  const failures: PrismaCheckFailure[] = [];
  for (const subcommand of [["format", "--check"], ["validate"]]) {
    const { exitCode, output } = await runPrisma(
      owner,
      schemaFromOwner,
      subcommand,
    );
    if (exitCode !== 0) {
      failures.push({
        schema,
        command: `prisma ${subcommand.join(" ")}`,
        output,
      });
    }
  }
  return failures;
}

export async function findPrismaSchemaFailures(
  root: string,
  schemas: readonly string[],
): Promise<PrismaCheckFailure[]> {
  const queue = [...schemas];
  const failures: PrismaCheckFailure[] = [];
  const workers = Array.from(
    { length: Math.min(CONCURRENCY, queue.length) },
    async () => {
      let schema = queue.shift();
      while (schema !== undefined) {
        failures.push(...(await checkSchema(root, schema)));
        schema = queue.shift();
      }
    },
  );
  await Promise.all(workers);
  return failures.toSorted((a, b) =>
    `${a.schema} ${a.command}`.localeCompare(`${b.schema} ${b.command}`),
  );
}

export async function trackedPrismaSchemas(root: string): Promise<string[]> {
  const listed = await run(["git", "ls-files", "-z", "--", "*.prisma"], {
    cwd: root,
    capture: true,
    echoCapturedStdout: false,
  });
  return selectSchemas(listed.stdout.split("\0").filter((p) => p !== ""));
}

async function trackedSqlFiles(root: string): Promise<string[]> {
  const listed = await run(["git", "ls-files", "-z", "--", "*.sql"], {
    cwd: root,
    capture: true,
    echoCapturedStdout: false,
  });
  return listed.stdout.split("\0").filter((p) => p !== "");
}

function reportSquawkRegressions(
  regressions: ReturnType<typeof evaluateSquawkRatchet>["regressions"],
): number {
  if (regressions.length === 0) return 0;
  console.error(
    `\nFAIL unsafe PostgreSQL migration DDL reported by squawk (${String(regressions.length)} regression(s)):`,
  );
  for (const reg of regressions) {
    console.error(
      `    ${reg.file} [${reg.rule}]: ${String(reg.actualCount)} finding(s) (baseline: ${String(reg.baselineCount)})`,
    );
    for (const sample of reg.sampleFindings) {
      const help =
        sample.help !== undefined && sample.help !== null && sample.help !== ""
          ? ` — ${sample.help}`
          : "";
      console.error(
        `      line ${String(sample.line)}: ${sample.message}${help}`,
      );
    }
  }
  return regressions.length;
}

if (import.meta.main) {
  const writeBaselines = process.argv.includes("--write-baselines");
  const root = path.resolve(import.meta.dir, "../../..");
  const schemas = await trackedPrismaSchemas(root);
  if (schemas.length === 0) {
    throw new Error("check-prisma-schemas: no tracked Prisma schemas found");
  }

  const schemaTexts = await Promise.all(
    schemas.map(async (schema) => ({
      schema,
      text: await Bun.file(path.join(root, schema)).text(),
    })),
  );

  const postgresSchemas = schemaTexts
    .filter(({ text }) => isPostgresqlSchema(text))
    .map(({ schema }) => schema);
  const allUnindexedFks = schemaTexts
    .flatMap(({ schema, text }) => findUnindexedForeignKeys(schema, text))
    .toSorted();

  const pgMigrations = selectPostgresMigrations(
    await trackedSqlFiles(root),
    postgresSchemas,
  );

  const [failures, squawkFindings] = await Promise.all([
    findPrismaSchemaFailures(root, schemas),
    runSquawk(root, pgMigrations),
  ]);

  const fkBaselineFile = Bun.file(path.join(root, FK_INDEX_BASELINE_PATH));
  const squawkBaselineFile = Bun.file(path.join(root, SQUAWK_BASELINE_PATH));

  if (writeBaselines) {
    await Promise.all([
      fkBaselineFile.write(formatFkIndexBaseline(allUnindexedFks)),
      squawkBaselineFile.write(
        formatSquawkBaseline(summarizeSquawkFindings(squawkFindings)),
      ),
    ]);
    console.log(
      `check-prisma-schemas: wrote ${FK_INDEX_BASELINE_PATH} (${String(allUnindexedFks.length)} unindexed FKs) and ${SQUAWK_BASELINE_PATH} (${String(Object.keys(summarizeSquawkFindings(squawkFindings)).length)} migration files)`,
    );
    process.exit(0);
  }

  const fkBaseline = parseFkIndexBaseline(await fkBaselineFile.text());
  const fkRatchet = evaluateFkIndexRatchet(allUnindexedFks, fkBaseline);

  const squawkBaseline = parseSquawkBaseline(await squawkBaselineFile.text());
  const squawkRatchet = evaluateSquawkRatchet(squawkFindings, squawkBaseline);

  let errorCount = 0;

  for (const failure of failures) {
    errorCount += 1;
    console.error(`FAIL ${failure.schema}: ${failure.command}`);
    console.error(
      failure.output
        .split("\n")
        .map((line) => `    ${line}`)
        .join("\n"),
    );
  }

  if (fkRatchet.unindexedNew.length > 0) {
    errorCount += fkRatchet.unindexedNew.length;
    console.error(
      `\nFAIL unindexed Prisma foreign keys (${String(fkRatchet.unindexedNew.length)} new — add @@index([...]) or @unique on the FK column(s)):`,
    );
    for (const entry of fkRatchet.unindexedNew) {
      console.error(`    ${entry}`);
    }
  }

  if (fkRatchet.staleBaseline.length > 0) {
    errorCount += fkRatchet.staleBaseline.length;
    console.error(
      `\nFAIL stale entries in ${FK_INDEX_BASELINE_PATH} (${String(fkRatchet.staleBaseline.length)} fixed/removed — shrink the baseline via \`bun run check-prisma-schemas -- --write-baselines\`):`,
    );
    for (const entry of fkRatchet.staleBaseline) {
      console.error(`    ${entry}`);
    }
  }

  errorCount += reportSquawkRegressions(squawkRatchet.regressions);

  if (squawkRatchet.staleEntries.length > 0) {
    errorCount += squawkRatchet.staleEntries.length;
    console.error(
      `\nFAIL stale entries in ${SQUAWK_BASELINE_PATH} (${String(squawkRatchet.staleEntries.length)} resolved/removed — shrink the baseline via \`bun run check-prisma-schemas -- --write-baselines\`):`,
    );
    for (const stale of squawkRatchet.staleEntries) {
      console.error(
        `    ${stale.file} [${stale.rule}]: baseline ${String(stale.baselineCount)} -> actual ${String(stale.actualCount)}`,
      );
    }
  }

  if (errorCount > 0) {
    console.error(
      `\ncheck-prisma-schemas: FAIL (${String(errorCount)} issue(s) across ${String(schemas.length)} schemas and ${String(pgMigrations.length)} PostgreSQL migrations).`,
    );
    process.exit(1);
  }

  console.log(
    `check-prisma-schemas: OK (${String(schemas.length)} schemas formatted and valid; ${String(allUnindexedFks.length)} baselined unindexed FKs, 0 new; ${String(pgMigrations.length)} PostgreSQL migrations linted with squawk, 0 new findings)`,
  );
}
