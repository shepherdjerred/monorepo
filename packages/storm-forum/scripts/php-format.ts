/**
 * Formats the forum's PHP, or with `--check` fails on a file that is not
 * formatted. PHP and Composer are pinned in the root `.mise.toml`; PHP-CS-Fixer
 * is pinned in `composer.lock` and installed into `node_modules/.composer`, which
 * git, Turbo and image builds already leave out.
 */
import path from "node:path";
import { z } from "zod";

const root = path.resolve(import.meta.dir, "..");

async function pinnedTool(name: string): Promise<string> {
  const child = Bun.spawn(["mise", "which", name], {
    cwd: root,
    stdout: "pipe",
    stderr: "inherit",
    windowsHide: true,
  });
  const [stdout, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    child.exited,
  ]);
  if (exitCode !== 0) {
    throw new Error(`${name} is not installed; run "mise install"`);
  }
  return stdout.trim();
}

async function php(
  executable: string,
  args: readonly string[],
  env: Readonly<Record<string, string>> = {},
): Promise<void> {
  const child = Bun.spawn([executable, "php-cli", ...args], {
    cwd: root,
    env: { ...Bun.env, GITHUB_DOWNLOAD_TOKEN: undefined, ...env },
    stdin: "ignore",
    stdout: "inherit",
    stderr: "inherit",
    windowsHide: true,
  });
  const exitCode = await child.exited;
  if (exitCode !== 0) process.exit(exitCode);
}

/**
 * Composer downloads packages through api.github.com, whose anonymous quota CI
 * exhausts, so CI lends it the download-only identity mise uses.
 */
function composerAuth(): Record<string, string> {
  const token = Bun.env["GITHUB_DOWNLOAD_TOKEN"];
  return token === undefined || token === ""
    ? {}
    : {
        COMPOSER_AUTH: JSON.stringify({
          "github-oauth": { "github.com": token },
        }),
      };
}

const [mode] = z
  .union([z.tuple([]), z.tuple([z.literal("--check")])])
  .parse(Bun.argv.slice(2));
const frankenphp = await pinnedTool("frankenphp");
const composer = await pinnedTool("composer.phar");
await php(
  frankenphp,
  [composer, "install", "--no-interaction", "--no-plugins", "--no-scripts"],
  composerAuth(),
);
// Sequential, because parallel workers restart PHP without `php-cli`.
await php(frankenphp, [
  "node_modules/.composer/bin/php-cs-fixer",
  ...(mode === "--check" ? ["check", "--diff"] : ["fix"]),
  "--sequential",
  "--show-progress=none",
]);
