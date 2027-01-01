import { access, readdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  type Browser,
  type BrowserContext,
  chromium,
  type Frame,
  type Locator,
  type Page,
} from "patchright-core";
import {
  type ChromiumEnvConfig,
  loadChromiumEnvConfig,
  type ProcessEnv,
  readProcessEnv,
} from "#config";
import type {
  BrowserEngineAdapter,
  ContextOptions,
  PersistentLaunchOptions,
  PoolLaunchOptions,
  ResolvedBrowserBinary,
} from "./adapter.ts";
import { probeChromiumVersion } from "./chromium-version.ts";

async function isExecutable(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function findPlaywrightCacheChrome(
  cacheDir: string,
): Promise<string | null> {
  let entries: string[];
  try {
    entries = await readdir(cacheDir);
  } catch {
    return null;
  }
  const chromiumDirs = entries
    .filter((entry) => entry.startsWith("chromium-"))
    // By revision number, so chromium-1255 is newer than chromium-999.
    .sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
  for (const dir of chromiumDirs) {
    const candidates = [
      path.join(cacheDir, dir, "chrome-linux64", "chrome"),
      path.join(cacheDir, dir, "chrome-linux-arm64", "chrome"),
      path.join(cacheDir, dir, "chrome-linux", "chrome"),
      path.join(
        cacheDir,
        dir,
        "chrome-mac-arm64",
        "Google Chrome for Testing.app",
        "Contents",
        "MacOS",
        "Google Chrome for Testing",
      ),
      path.join(
        cacheDir,
        dir,
        "chrome-mac-x64",
        "Google Chrome for Testing.app",
        "Contents",
        "MacOS",
        "Google Chrome for Testing",
      ),
      path.join(
        cacheDir,
        dir,
        "chrome-mac",
        "Google Chrome for Testing.app",
        "Contents",
        "MacOS",
        "Google Chrome for Testing",
      ),
      path.join(cacheDir, dir, "chrome-win64", "chrome.exe"),
      path.join(cacheDir, dir, "chrome-win", "chrome.exe"),
    ];
    for (const candidate of candidates) {
      if (await isExecutable(candidate)) return candidate;
    }
  }
  return null;
}

function relativeCftBinaryPath(): string {
  const cftPlatform =
    process.platform === "darwin"
      ? process.arch === "arm64"
        ? "mac-arm64"
        : "mac-x64"
      : process.platform === "win32"
        ? "win64"
        : "linux64";

  if (process.platform === "darwin") {
    return path.join(
      `chrome-${cftPlatform}`,
      "Google Chrome for Testing.app",
      "Contents",
      "MacOS",
      "Google Chrome for Testing",
    );
  }
  if (process.platform === "win32") {
    return path.join(`chrome-${cftPlatform}`, "chrome.exe");
  }
  return path.join(`chrome-${cftPlatform}`, "chrome");
}

/** Finds a browser that `toolkit browser setup` installed in our own folder. */
export async function findOwnedChrome(
  browsersDir: string,
): Promise<string | null> {
  const direct = path.join(browsersDir, relativeCftBinaryPath());
  if (await isExecutable(direct)) return direct;
  return findPlaywrightCacheChrome(browsersDir);
}

function collectPlaywrightCacheDirs(
  home: string,
  envConfig: ChromiumEnvConfig,
): string[] {
  const raw = [
    envConfig.playwrightBrowsersPath,
    "/ms-playwright",
    path.join(home, "Library", "Caches", "ms-playwright"),
    path.join(home, ".cache", "ms-playwright"),
    envConfig.localAppData === undefined
      ? undefined
      : path.join(envConfig.localAppData, "ms-playwright"),
  ];
  const dirs: string[] = [];
  for (const item of raw) {
    if (item !== undefined && item.length > 0) {
      dirs.push(item);
    }
  }
  return dirs;
}

export async function findChromeForTesting(
  browsersDir: string,
  env: ProcessEnv = readProcessEnv(),
): Promise<string | null> {
  const envConfig = loadChromiumEnvConfig(env);
  const explicit = envConfig.executablePath;
  if (explicit !== undefined && (await isExecutable(explicit))) {
    return explicit;
  }

  const home = os.homedir();
  const owned = await findOwnedChrome(browsersDir);
  if (owned !== null) return owned;

  for (const cacheDir of collectPlaywrightCacheDirs(home, envConfig)) {
    const found = await findPlaywrightCacheChrome(cacheDir);
    if (found !== null) return found;
  }

  try {
    const patchrightDefault = chromium.executablePath();
    if (await isExecutable(patchrightDefault)) return patchrightDefault;
  } catch {
    return null;
  }
  return null;
}

function buildStealthUserAgent(version: string | null): string {
  const major = version?.split(".")[0] ?? "145";
  const platformToken =
    process.platform === "darwin"
      ? "Macintosh; Intel Mac OS X 10_15_7"
      : process.platform === "win32"
        ? "Windows NT 10.0; Win64; x64"
        : "X11; Linux x86_64";
  return `Mozilla/5.0 (${platformToken}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

function isRunningInContainer(): boolean {
  return process.platform === "linux" && loadChromiumEnvConfig().noSandbox;
}

/**
 * Makes Chromium itself fail these destinations. The navigation policy only
 * sees the address a caller opens, not redirects or requests made by a page.
 */
export function blockedHostArgs(
  hosts: readonly string[],
  loopbackPorts: readonly number[],
): string[] {
  const patterns = [
    ...hosts.flatMap((host) => [host, `${host}.`]),
    ...["127.0.0.1", "localhost", "[::1]"].flatMap((host) =>
      loopbackPorts.map((port) => `${host}:${String(port)}`),
    ),
  ];
  return patterns.length === 0
    ? []
    : [
        `--host-resolver-rules=${patterns.map((pattern) => `MAP ${pattern} ~NOTFOUND`).join(",")}`,
      ];
}

function baseChromiumArgs(headlessNew: boolean): string[] {
  const args = [
    "--disable-blink-features=AutomationControlled",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-sync",
    "--disable-dev-shm-usage",
  ];
  if (headlessNew) {
    args.push("--headless=new");
  }
  if (isRunningInContainer()) {
    args.push("--no-sandbox", "--disable-setuid-sandbox");
  }
  return args;
}

/**
 * The daemon and the cluster service close their browsers on these signals.
 * Playwright's own handlers kill Chrome first, which loses recent cookies and
 * leaves the profile locked.
 */
const OWNER_HANDLES_SIGNALS = { handleSIGINT: false, handleSIGTERM: false };

export class ChromiumAdapter implements BrowserEngineAdapter {
  readonly kind = "chromium" as const;
  readonly supportsExtensions = true;
  readonly supportsNetworkIntercept = true;
  readonly supportsStealth = true;

  private cachedVersion: string | null = null;
  private readonly blockedArgs: readonly string[];

  constructor(
    blocked: {
      readonly blockedHosts?: readonly string[] | undefined;
      readonly blockedLoopbackPorts?: readonly number[] | undefined;
    } = {},
  ) {
    this.blockedArgs = blockedHostArgs(
      blocked.blockedHosts ?? [],
      blocked.blockedLoopbackPorts ?? [],
    );
  }

  detectBinary = async (
    browsersDir: string,
  ): Promise<ResolvedBrowserBinary> => {
    const executablePath = await findChromeForTesting(browsersDir);
    if (executablePath === null) {
      return { executablePath: null, version: null };
    }
    const version = await probeChromiumVersion(executablePath);
    this.cachedVersion = version;
    return { executablePath, version };
  };

  launchSharedBrowser = async (
    options: PoolLaunchOptions,
  ): Promise<Browser> => {
    const args = [...baseChromiumArgs(options.headless), ...this.blockedArgs];
    return chromium.launch({
      ...OWNER_HANDLES_SIGNALS,
      ...(options.executablePath === undefined
        ? {}
        : { executablePath: options.executablePath }),
      headless: options.headless,
      args,
    });
  };

  createIsolatedContext = async (
    browser: Browser,
    options: ContextOptions,
  ): Promise<BrowserContext> => {
    const userAgent =
      options.userAgentOverride ?? buildStealthUserAgent(this.cachedVersion);
    return browser.newContext({
      userAgent,
      viewport: options.viewport ?? { width: 1440, height: 900 },
      ...(options.colorScheme === undefined
        ? {}
        : { colorScheme: options.colorScheme }),
      ...(options.recordVideoDir === undefined
        ? {}
        : {
            recordVideo: {
              dir: options.recordVideoDir,
              size: options.viewport ?? { width: 1280, height: 720 },
            },
          }),
    });
  };

  launchPersistentContext = async (
    options: PersistentLaunchOptions,
  ): Promise<BrowserContext> => {
    const useHeadlessNew = options.headless && options.useXvfb !== true;
    const args = [...baseChromiumArgs(useHeadlessNew), ...this.blockedArgs];
    if (options.disableHttp2 === true) args.push("--disable-http2");
    if (options.extensionDirs.length > 0) {
      const joined = options.extensionDirs.join(",");
      args.push(
        `--disable-extensions-except=${joined}`,
        `--load-extension=${joined}`,
      );
    }
    const userAgent =
      options.userAgentOverride ?? buildStealthUserAgent(this.cachedVersion);
    return chromium.launchPersistentContext(options.profileDir, {
      ...OWNER_HANDLES_SIGNALS,
      ...(options.executablePath === undefined
        ? {}
        : { executablePath: options.executablePath }),
      headless: false,
      args,
      userAgent,
      viewport: options.viewport ?? { width: 1280, height: 720 },
      ...(options.colorScheme === undefined
        ? {}
        : { colorScheme: options.colorScheme }),
      ...(options.recordVideoDir === undefined
        ? {}
        : {
            recordVideo: {
              dir: options.recordVideoDir,
              size: options.viewport ?? { width: 1280, height: 720 },
            },
          }),
    });
  };

  resolveLocator = (
    target: Page | Frame,
    input: {
      readonly ref?: string | undefined;
      readonly selector?: string | undefined;
    },
  ): Locator => {
    if (input.ref !== undefined) {
      const normalized = input.ref.replace(/^@/u, "").trim();
      return target.locator(`aria-ref=${normalized}`);
    }
    if (input.selector !== undefined) {
      return target.locator(input.selector);
    }
    throw new Error("Either ref or selector is required to locate an element");
  };
}
