/**
 * Fails when a tracked Prisma schema is not formatted or does not validate.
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
 * the owning package.
 */

import path from "node:path";

import { run } from "../../lib/run.ts";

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

if (import.meta.main) {
  const root = path.resolve(import.meta.dir, "../../..");
  const schemas = await trackedPrismaSchemas(root);
  if (schemas.length === 0) {
    throw new Error("check-prisma-schemas: no tracked Prisma schemas found");
  }
  const failures = await findPrismaSchemaFailures(root, schemas);
  for (const failure of failures) {
    console.error(`FAIL ${failure.schema}: ${failure.command}`);
    console.error(
      failure.output
        .split("\n")
        .map((line) => `    ${line}`)
        .join("\n"),
    );
  }
  if (failures.length > 0) {
    console.error(
      `\ncheck-prisma-schemas: FAIL (${String(failures.length)} failure(s) across ${String(schemas.length)} schemas). Run \`prisma format\` in the owning package and fix validation errors.`,
    );
    process.exit(1);
  }
  console.log(
    `check-prisma-schemas: OK (${String(schemas.length)} schemas formatted and valid)`,
  );
}
