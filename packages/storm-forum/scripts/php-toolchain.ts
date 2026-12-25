/**
 * Runs the forum's PHP development tools. PHP and Composer are pinned in the
 * root `.mise.toml`; the tools are pinned in `composer.lock` and installed into
 * `node_modules/.composer`, which git, Turbo and image builds already leave out.
 */
import path from "node:path";

export const packageRoot = path.resolve(import.meta.dir, "..");

export type PhpResult = { readonly exitCode: number; readonly stdout: string };

async function pinnedTool(name: string): Promise<string> {
  const child = Bun.spawn(["mise", "which", name], {
    cwd: packageRoot,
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
  env: Readonly<Record<string, string>>,
): Promise<PhpResult> {
  const child = Bun.spawn([executable, "php-cli", ...args], {
    cwd: packageRoot,
    env: { ...Bun.env, GITHUB_DOWNLOAD_TOKEN: undefined, ...env },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "inherit",
    windowsHide: true,
  });
  const [stdout, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    child.exited,
  ]);
  return { exitCode, stdout };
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

/** Installs the locked tools, then runs one of them from the package root. */
export async function runComposerTool(
  tool: string,
  args: readonly string[],
  env: Readonly<Record<string, string>> = {},
): Promise<PhpResult> {
  const frankenphp = await pinnedTool("frankenphp");
  const composer = await pinnedTool("composer.phar");
  const install = await php(
    frankenphp,
    [composer, "install", "--no-interaction", "--no-plugins", "--no-scripts"],
    composerAuth(),
  );
  if (install.exitCode !== 0) {
    process.stdout.write(install.stdout);
    throw new Error("composer install failed");
  }
  return php(frankenphp, [`node_modules/.composer/bin/${tool}`, ...args], env);
}
