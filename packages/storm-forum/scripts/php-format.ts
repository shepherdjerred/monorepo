/**
 * Formats the forum's PHP, or with `--check` fails on a file that is not
 * formatted.
 */
import { z } from "zod";
import { runComposerTool } from "#scripts/php-toolchain.ts";

const [mode] = z
  .union([z.tuple([]), z.tuple([z.literal("--check")])])
  .parse(Bun.argv.slice(2));
// Sequential, because parallel workers restart PHP without `php-cli`.
const { exitCode, stdout } = await runComposerTool("php-cs-fixer", [
  ...(mode === "--check" ? ["check", "--diff"] : ["fix"]),
  "--sequential",
  "--show-progress=none",
]);
process.stdout.write(stdout);
process.exitCode = exitCode;
