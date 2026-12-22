import type { Browser } from "patchright-core";
import type {
  DoctorCheck,
  DoctorReport,
  ExtensionManifest,
  ExtensionStatus,
} from "#contract/fleet-schemas.ts";
import type { BrowserEngineAdapter } from "#engine/adapter.ts";
import {
  inspectInstalledExtensions,
  loadExtensionManifest,
} from "#engine/extensions.ts";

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
    if (!want || !this.adapter.supportsExtensions) return { dirs: [], ids: [] };
    if (this.cachedExtensions.length === 0) await this.refresh();
    const installed = this.cachedExtensions.filter((ext) => ext.installed);
    return {
      dirs: installed.map((e) => e.path),
      ids: installed.map((e) => e.id),
    };
  }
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
          : `${options.binaryPath} (${options.binaryVersion ?? "unknown version"})`,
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
