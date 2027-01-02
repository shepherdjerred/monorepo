/**
 * Runs the forum's PHP development tools. PHP and Composer are pinned in the
 * root `.mise.toml`; the tools are pinned in `composer.lock`, verified against
 * `composer-checksums.json`, and installed into `node_modules/.composer`, which
 * git, Turbo and image builds already leave out.
 */
import { createHash } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

export const packageRoot = path.resolve(import.meta.dir, "..");

export type PhpResult = { readonly exitCode: number; readonly stdout: string };

const LockedPackageSchema = z.object({
  name: z.string().min(1),
  version: z.string().min(1),
  dist: z.object({
    reference: z.string().min(1),
  }),
});

const ComposerLockSchema = z.object({
  "content-hash": z.string().min(1),
  packages: z.array(LockedPackageSchema),
  "packages-dev": z.array(LockedPackageSchema),
});

const ComposerChecksumsSchema = z.object({
  lockContentHash: z.string().min(1),
  composerJsonSha256: z.string().regex(/^[a-f0-9]{64}$/u),
  composerLockSha256: z.string().regex(/^[a-f0-9]{64}$/u),
  packages: z.record(
    z.string().min(1),
    z.object({
      version: z.string().min(1),
      reference: z.string().min(1),
      treeSha256: z.string().regex(/^[a-f0-9]{64}$/u),
    }),
  ),
});

const NUL_BYTE = new Uint8Array([0]);

function sha256Text(text: string): string {
  return createHash("sha256")
    .update(text.replaceAll("\r\n", "\n"), "utf8")
    .digest("hex");
}

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

async function collectRelativeFiles(
  rootDir: string,
  currentDir: string,
  relBase: string,
  files: string[],
): Promise<void> {
  const entries = await readdir(currentDir);
  for (const entry of entries) {
    const fullPath = path.join(currentDir, entry);
    const relPath = relBase === "" ? entry : `${relBase}/${entry}`;
    const entryStat = await lstat(fullPath);
    if (entryStat.isSymbolicLink()) {
      throw new Error(
        `Unexpected symbolic link in Composer package tree: ${relPath}`,
      );
    }
    if (entryStat.isDirectory()) {
      await collectRelativeFiles(rootDir, fullPath, relPath, files);
    } else if (entryStat.isFile()) {
      files.push(relPath);
    } else {
      throw new Error(
        `Unexpected non-regular file in Composer package tree: ${relPath}`,
      );
    }
  }
}

/**
 * Computes a deterministic SHA-256 digest over every file in a directory tree
 * by sorting relative POSIX paths and hashing `path + NUL + bytes + NUL`.
 */
export async function hashPackageTree(dir: string): Promise<string> {
  const files: string[] = [];
  await collectRelativeFiles(dir, dir, "", files);
  files.sort(compareCodeUnits);
  const hasher = createHash("sha256");
  for (const relPath of files) {
    hasher.update(relPath, "utf8");
    hasher.update(NUL_BYTE);
    hasher.update(await readFile(path.join(dir, relPath)));
    hasher.update(NUL_BYTE);
  }
  return hasher.digest("hex");
}

type LockedPackage = z.infer<typeof LockedPackageSchema>;
type ExpectedPackage = z.infer<
  typeof ComposerChecksumsSchema
>["packages"][string];

async function verifyLockedPackage(
  vendorDir: string,
  pkg: LockedPackage,
  expected: ExpectedPackage | undefined,
): Promise<void> {
  if (expected === undefined) {
    throw new Error(
      `Locked Composer package missing from composer-checksums.json: ${pkg.name}`,
    );
  }
  if (expected.version !== pkg.version) {
    throw new Error(
      `Composer package version mismatch for ${pkg.name}: expected ${expected.version}, got ${pkg.version}`,
    );
  }
  if (expected.reference !== pkg.dist.reference) {
    throw new Error(
      `Composer package dist reference mismatch for ${pkg.name}: expected ${expected.reference}, got ${pkg.dist.reference}`,
    );
  }
  const pkgDir = path.join(vendorDir, ...pkg.name.split("/"));
  const actualTreeSha = await hashPackageTree(pkgDir);
  if (actualTreeSha !== expected.treeSha256) {
    throw new Error(
      `Composer package tree SHA-256 mismatch for ${pkg.name}: expected ${expected.treeSha256}, got ${actualTreeSha}`,
    );
  }
}

/**
 * Verifies `composer.json`, `composer.lock`, and every extracted Composer
 * package tree against `composer-checksums.json`. Wipes `node_modules/.composer`
 * and throws on any mismatch.
 */
export async function verifyComposerInstallation(
  rootDir: string = packageRoot,
): Promise<void> {
  const vendorDir = path.join(rootDir, "node_modules", ".composer");
  try {
    const [composerJsonText, composerLockText, checksumsText] =
      await Promise.all([
        readFile(path.join(rootDir, "composer.json"), "utf8"),
        readFile(path.join(rootDir, "composer.lock"), "utf8"),
        readFile(path.join(rootDir, "composer-checksums.json"), "utf8"),
      ]);

    const lock = ComposerLockSchema.parse(JSON.parse(composerLockText));
    const checksums = ComposerChecksumsSchema.parse(JSON.parse(checksumsText));

    if (lock["content-hash"] !== checksums.lockContentHash) {
      throw new Error(
        `composer.lock content-hash mismatch: expected ${checksums.lockContentHash}, got ${lock["content-hash"]}`,
      );
    }

    const actualJsonSha = sha256Text(composerJsonText);
    if (actualJsonSha !== checksums.composerJsonSha256) {
      throw new Error(
        `composer.json SHA-256 mismatch: expected ${checksums.composerJsonSha256}, got ${actualJsonSha}`,
      );
    }

    const actualLockSha = sha256Text(composerLockText);
    if (actualLockSha !== checksums.composerLockSha256) {
      throw new Error(
        `composer.lock SHA-256 mismatch: expected ${checksums.composerLockSha256}, got ${actualLockSha}`,
      );
    }

    const lockedPackages = [...lock.packages, ...lock["packages-dev"]];
    const lockedNames = new Set(lockedPackages.map((pkg) => pkg.name));
    for (const expectedName of Object.keys(checksums.packages)) {
      if (!lockedNames.has(expectedName)) {
        throw new Error(
          `composer-checksums.json lists package not in composer.lock: ${expectedName}`,
        );
      }
    }

    for (const pkg of lockedPackages) {
      await verifyLockedPackage(vendorDir, pkg, checksums.packages[pkg.name]);
    }
  } catch (error) {
    await rm(vendorDir, { recursive: true, force: true });
    throw error;
  }
}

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

/** Runs one of the package's own PHP scripts, which needs no Composer tool. */
export async function runPhpScript(
  args: readonly string[],
  env: Readonly<Record<string, string>> = {},
): Promise<PhpResult> {
  return php(await pinnedTool("frankenphp"), args, env);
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

async function withComposerLock<T>(action: () => Promise<T>): Promise<T> {
  const lockDir = path.join(packageRoot, "node_modules", ".composer.lock");
  await mkdir(path.dirname(lockDir), { recursive: true });
  for (let attempt = 0; attempt < 300; attempt += 1) {
    try {
      await mkdir(lockDir);
      break;
    } catch (error) {
      if (
        attempt === 299 ||
        !(error instanceof Error) ||
        !("code" in error) ||
        error.code !== "EEXIST"
      ) {
        throw error;
      }
      await Bun.sleep(100);
    }
  }
  try {
    return await action();
  } finally {
    await rm(lockDir, { recursive: true, force: true });
  }
}

async function isComposerVerified(rootDir: string): Promise<boolean> {
  try {
    await verifyComposerInstallation(rootDir);
    return true;
  } catch (error) {
    if (error instanceof Error) {
      return false;
    }
    throw error;
  }
}

/**
 * Installs the locked tools without running Composer plugins or scripts,
 * verifies every extracted package tree against `composer-checksums.json`,
 * then runs the requested tool from the package root.
 */
export async function runComposerTool(
  tool: string,
  args: readonly string[],
  env: Readonly<Record<string, string>> = {},
): Promise<PhpResult> {
  const frankenphp = await pinnedTool("frankenphp");
  const composer = await pinnedTool("composer.phar");
  await withComposerLock(async () => {
    if (await isComposerVerified(packageRoot)) {
      return;
    }
    const install = await php(
      frankenphp,
      [
        composer,
        "install",
        "--no-interaction",
        "--no-plugins",
        "--no-scripts",
        "--prefer-dist",
      ],
      composerAuth(),
    );
    if (install.exitCode !== 0) {
      process.stdout.write(install.stdout);
      throw new Error("composer install failed");
    }
    await verifyComposerInstallation(packageRoot);
  });
  return php(frankenphp, [`node_modules/.composer/bin/${tool}`, ...args], env);
}
