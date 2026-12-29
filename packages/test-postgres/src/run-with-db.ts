import { parseArgs } from "node:util";
import { z } from "zod";
import { createEmptyTestDatabase } from "./index.ts";
import { TEST_DATABASE_PREFIXES } from "./sweep.ts";

const PrefixSchema = z.enum(TEST_DATABASE_PREFIXES);

function parseCliArgs(argv: readonly string[]): {
  readonly prefix: z.infer<typeof PrefixSchema>;
  readonly envVar: string;
  readonly command: readonly string[];
} {
  const separator = argv.indexOf("--");
  const optionArgs = separator === -1 ? [...argv] : argv.slice(0, separator);
  const command = separator === -1 ? [] : argv.slice(separator + 1);
  const { values } = parseArgs({
    args: optionArgs,
    options: {
      prefix: { type: "string" },
      env: { type: "string" },
    },
    strict: true,
    allowPositionals: false,
  });
  const parsedPrefix = PrefixSchema.safeParse(values.prefix);
  if (
    !parsedPrefix.success ||
    values.env === undefined ||
    values.env === "" ||
    command.length === 0
  ) {
    throw new Error(
      `Usage: bun run-with-db.ts --prefix <${TEST_DATABASE_PREFIXES.join("|")}> --env <ENV_VAR> -- <command...>`,
    );
  }
  return { prefix: parsedPrefix.data, envVar: values.env, command };
}

async function main(): Promise<void> {
  const { prefix, envVar, command } = parseCliArgs(Bun.argv.slice(2));
  const database = await createEmptyTestDatabase({
    prefix,
    kind: "test",
    user: "postgres",
  });
  try {
    const child = Bun.spawn([...command], {
      env: { ...Bun.env, [envVar]: database.url },
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
      windowsHide: true,
    });
    process.exitCode = await child.exited;
  } finally {
    await database.drop();
  }
}

await main();
