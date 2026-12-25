/**
 * Type-checks the forum's PHP with PHPStan (`phpstan.neon`), or with
 * `--update-baseline` rewrites `phpstan-baseline.neon` from today's findings.
 * The root quality ratchet fails when a file's findings in it rise.
 */
import path from "node:path";
import { z } from "zod";
import { packageRoot, runComposerTool } from "#scripts/php-toolchain.ts";

const [mode] = z
  .union([z.tuple([]), z.tuple([z.literal("--update-baseline")])])
  .parse(Bun.argv.slice(2));
const { exitCode, stdout } = await runComposerTool(
  "phpstan",
  [
    "analyse",
    "--configuration=phpstan.neon",
    "--memory-limit=1G",
    "--no-progress",
    "--error-format=table",
    // One process, because parallel workers restart PHP without `php-cli`. It
    // also turns off the result cache, so every run analyses every file.
    "--debug",
    ...(mode === "--update-baseline"
      ? ["--generate-baseline=phpstan-baseline.neon", "--allow-empty-baseline"]
      : []),
  ],
  // PHPStan's restart, which only makes it faster, also drops `php-cli`. This
  // variable tells it that the restart has already happened.
  { PHPSTAN_RESTART: "frankenphp" },
);
// `--debug` names every file and collector as it goes.
const report = stdout
  .split("\n")
  .filter(
    (line) =>
      !line.startsWith(`${packageRoot}${path.sep}`) &&
      !/^Running \S+ on the collected data$/u.test(line),
  )
  .join("\n")
  .trim();
process.stdout.write(`${report}\n`);
process.exitCode = exitCode;
