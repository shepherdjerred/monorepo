import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findChromeForTesting } from "#engine/chromium.ts";
import {
  installExtensionsFromManifest,
  loadExtensionManifest,
} from "#engine/extensions.ts";
import {
  EXTENSIONS_MANIFEST_REL,
  resolveBrowserPaths,
} from "#protocol/paths.ts";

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
    const existing = await findChromeForTesting(paths.browsersDir);
    if (existing === null || Bun.argv.includes("--upgrade")) {
      const pkgJsonPath = fileURLToPath(
        import.meta.resolve("patchright-core/package.json"),
      );
      const cliEntry = path.join(path.dirname(pkgJsonPath), "cli.js");
      const proc = Bun.spawn(["bun", cliEntry, "install", "chromium"], {
        stdout: "inherit",
        stderr: "inherit",
        windowsHide: true,
      });
      const exitCode = await proc.exited;
      if (exitCode !== 0) {
        throw new Error(
          `patchright-core install chromium failed (${String(exitCode)})`,
        );
      }
    }
  }

  const manifest = await loadExtensionManifest(manifestPath);
  const statuses = await installExtensionsFromManifest({
    extensionsRoot: extensionsDir,
    manifest,
    antiCaptchaApiKey:
      options.antiCaptchaApiKey ?? Bun.env["ANTI_CAPTCHA_API_KEY"],
    requireAntiCaptchaKey:
      options.requireAntiCaptchaKey ??
      Bun.env["BROWSER_REQUIRE_ANTI_CAPTCHA"] === "1",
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
