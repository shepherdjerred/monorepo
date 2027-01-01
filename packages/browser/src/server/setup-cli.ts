import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildSubprocessEnv, loadSetupEnvConfig } from "#config";
import { findOwnedChrome } from "#engine/chromium.ts";
import {
  installExtensionsFromManifest,
  loadExtensionManifest,
} from "#engine/extensions.ts";
import {
  EXTENSIONS_MANIFEST_REL,
  resolveBrowserPaths,
} from "#protocol/paths.ts";

async function runPatchrightInstall(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): Promise<void> {
  const pkgJsonPath = fileURLToPath(
    import.meta.resolve("patchright-core/package.json"),
  );
  const cliEntry = path.join(path.dirname(pkgJsonPath), "cli.js");
  const proc = Bun.spawn(["bun", cliEntry, "install", ...args], {
    stdout: "inherit",
    stderr: "inherit",
    windowsHide: true,
    env,
  });
  const exitCode = await proc.exited;
  if (exitCode !== 0) {
    throw new Error(
      `patchright-core install ${args.join(" ")} failed (${String(exitCode)})`,
    );
  }
}

/**
 * Installs the Chromium this package is pinned to into our own folder, never
 * into one another tool may delete.
 */
async function installOwnedBrowser(browsersDir: string): Promise<void> {
  await mkdir(browsersDir, { recursive: true });
  await runPatchrightInstall(
    ["chromium", "--no-shell"],
    buildSubprocessEnv({ PLAYWRIGHT_BROWSERS_PATH: browsersDir }),
  );
  // Video recording looks for ffmpeg in Playwright's own cache. That cache is
  // shared, so an install there must not clean up other tools' browsers.
  await runPatchrightInstall(
    ["ffmpeg"],
    buildSubprocessEnv({ PLAYWRIGHT_SKIP_BROWSER_GC: "1" }),
  );
}

/**
 * Installs/updates Chrome for Testing (via patchright-core) and unpacks the
 * pinned extensions from `extensions.json`. Used by both `toolkit browser
 * setup|upgrade` on workstations and the Kubernetes init container.
 */
export async function runBrowserSetup(options: {
  readonly extensionsDir?: string | undefined;
  readonly manifestPath?: string | undefined;
  readonly installBrowser?: boolean | undefined;
  readonly antiCaptchaApiKey?: string | undefined;
  readonly requireAntiCaptchaKey?: boolean | undefined;
}): Promise<void> {
  const paths = resolveBrowserPaths();
  const extensionsDir = options.extensionsDir ?? paths.extensionsDir;
  const repoRoot = path.resolve(import.meta.dirname, "..", "..", "..", "..");
  const manifestPath =
    options.manifestPath ?? path.join(repoRoot, EXTENSIONS_MANIFEST_REL);

  await mkdir(extensionsDir, { recursive: true });

  if (options.installBrowser !== false) {
    const existing = await findOwnedChrome(paths.browsersDir);
    if (existing === null || Bun.argv.includes("--upgrade")) {
      await installOwnedBrowser(paths.browsersDir);
    }
    const browser = await findOwnedChrome(paths.browsersDir);
    if (browser === null) {
      throw new Error(
        `Chromium was installed but not found in ${paths.browsersDir}`,
      );
    }
    process.stdout.write(`chromium: ${browser}\n`);
  }

  const setupEnv = loadSetupEnvConfig();
  const manifest = await loadExtensionManifest(manifestPath);
  const statuses = await installExtensionsFromManifest({
    extensionsRoot: extensionsDir,
    manifest,
    antiCaptchaApiKey: options.antiCaptchaApiKey ?? setupEnv.antiCaptchaApiKey,
    requireAntiCaptchaKey:
      options.requireAntiCaptchaKey ?? setupEnv.requireAntiCaptchaKey,
  });
  for (const status of statuses) {
    process.stdout.write(`${status.id}@${status.version}: ${status.path}\n`);
  }
}

if (import.meta.main) {
  const extensionsOnly = Bun.argv.includes("--extensions-only");
  const destArgIdx = Bun.argv.indexOf("--extensions-dir");
  const extensionsDir =
    destArgIdx === -1 ? undefined : Bun.argv.at(destArgIdx + 1);
  const manifestIdx = Bun.argv.indexOf("--manifest");
  const manifestPath =
    manifestIdx === -1 ? undefined : Bun.argv.at(manifestIdx + 1);

  await runBrowserSetup({
    extensionsDir,
    manifestPath,
    installBrowser: !extensionsOnly,
  });
}
