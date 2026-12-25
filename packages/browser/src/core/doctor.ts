import os from "node:os";
import type { Browser } from "patchright-core";
import type {
  DoctorCheck,
  DoctorReport,
  ExtensionManifest,
  ExtensionStatus,
} from "#contract/fleet-schemas.ts";
import type { BrowserEngineAdapter } from "#engine/adapter.ts";
import { legacyPinchtabBrowsersDir } from "#engine/chromium.ts";
import {
  inspectInstalledExtensions,
  loadExtensionManifest,
} from "#engine/extensions.ts";
import { BrowserPolicyError } from "#security/policy.ts";

export class BrowserEnvironment {
  binaryPath: string | null = null;
  binaryVersion: string | null = null;
  cachedManifest: ExtensionManifest | null = null;
  cachedExtensions: ExtensionStatus[] = [];

  constructor(
    private readonly adapter: BrowserEngineAdapter,
    private readonly browsersDir: string,
    private readonly extensionsDir: string,
    private readonly manifestPath: string | undefined,
  ) {}

  async refresh(): Promise<void> {
    const detected = await this.adapter.detectBinary(this.browsersDir);
    this.binaryPath = detected.executablePath;
    this.binaryVersion = detected.version;
    if (this.manifestPath === undefined) return;
    try {
      this.cachedManifest = await loadExtensionManifest(this.manifestPath);
      this.cachedExtensions = await inspectInstalledExtensions(
        this.extensionsDir,
        this.cachedManifest,
      );
    } catch {
      this.cachedExtensions = [];
    }
  }

  async resolveExtensionDirs(want: boolean): Promise<{
    readonly dirs: string[];
    readonly ids: string[];
  }> {
    if (!want) return { dirs: [], ids: [] };
    if (!this.adapter.supportsExtensions) {
      throw new BrowserPolicyError(
        "BAD_REQUEST",
        "Browser extensions were requested, but the active engine does not support extensions",
      );
    }
    if (
      this.cachedExtensions.length === 0 ||
      this.cachedExtensions.some((ext) => !ext.installed)
    ) {
      await this.refresh();
    }
    if (this.cachedExtensions.length === 0) {
      throw new BrowserPolicyError(
        "BAD_REQUEST",
        "Browser extensions were requested, but no extensions manifest was loaded; run `toolkit browser setup`",
      );
    }
    const missing = this.cachedExtensions
      .filter((ext) => !ext.installed)
      .map((ext) => ext.id);
    if (missing.length > 0) {
      throw new BrowserPolicyError(
        "BAD_REQUEST",
        `Requested browser extensions are not installed (${missing.join(", ")}); run \`toolkit browser setup\``,
      );
    }
    return {
      dirs: this.cachedExtensions.map((e) => e.path),
      ids: this.cachedExtensions.map((e) => e.id),
    };
  }
}

/** A browser from PinchTab's folder works, but disappears with that folder. */
function legacyBrowserAdvice(binaryPath: string): string {
  const legacyDir = legacyPinchtabBrowsersDir(os.homedir(), Bun.env);
  return legacyDir !== null && binaryPath.startsWith(legacyDir)
    ? "; this belongs to PinchTab, run `toolkit browser setup` to install our own"
    : "";
}

export async function runBrowserDoctor(options: {
  readonly host: string;
  readonly binaryPath: string | null;
  readonly binaryVersion: string | null;
  readonly extensions: readonly ExtensionStatus[];
  readonly adapter: BrowserEngineAdapter;
  readonly ensureSharedBrowser: () => Promise<Browser>;
}): Promise<DoctorReport> {
  const checks: DoctorCheck[] = [
    {
      name: "chromium-binary",
      ok: options.binaryPath !== null,
      detail:
        options.binaryPath === null
          ? "No Chrome for Testing or Playwright Chromium binary found; run `toolkit browser setup`"
          : `${options.binaryPath} (${options.binaryVersion ?? "unknown version"})${legacyBrowserAdvice(options.binaryPath)}`,
    },
  ];

  for (const ext of options.extensions) {
    checks.push({
      name: `extension:${ext.id}`,
      ok: ext.installed,
      detail: ext.installed
        ? `v${ext.version} at ${ext.path}`
        : `missing at ${ext.path}; run \`toolkit browser setup\``,
    });
  }

  if (options.binaryPath !== null) {
    try {
      const browser = await options.ensureSharedBrowser();
      const ctx = await options.adapter.createIsolatedContext(browser, {});
      try {
        const page = await ctx.newPage();
        await page.setContent("<title>doctor</title><button>ok</button>");
        const wd: unknown = await page.evaluate("navigator.webdriver");
        const snap = await page.ariaSnapshot({ mode: "ai" });
        checks.push({
          name: "cdp-launch-and-stealth",
          ok: wd === false && snap.includes("button"),
          detail: `webdriver=${String(wd)}, ariaSnapshot=${snap.includes("button") ? "ok" : "empty"}`,
        });
      } finally {
        await ctx.close();
      }
    } catch (error) {
      checks.push({
        name: "cdp-launch-and-stealth",
        ok: false,
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return {
    ok: checks.every((check) => check.ok),
    host: options.host,
    platform: `${process.platform}/${process.arch}`,
    runtime: `bun ${Bun.version}`,
    chromiumPath: options.binaryPath,
    chromiumVersion: options.binaryVersion,
    extensions: [...options.extensions],
    checks,
    checkedAt: new Date().toISOString(),
  };
}
