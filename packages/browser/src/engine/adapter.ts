import type {
  Browser,
  BrowserContext,
  Frame,
  Locator,
  Page,
} from "patchright-core";
import type { ColorScheme, EngineKind, Viewport } from "#contract/schemas.ts";

export type PoolLaunchOptions = {
  readonly executablePath?: string | undefined;
  readonly headless: boolean;
  readonly userAgentOverride?: string | undefined;
};

export type PersistentLaunchOptions = {
  readonly profileDir: string;
  readonly executablePath?: string | undefined;
  readonly headless: boolean;
  readonly useXvfb?: boolean | undefined;
  /** Use HTTP/1.1 only. */
  readonly disableHttp2?: boolean | undefined;
  readonly extensionDirs: readonly string[];
  readonly viewport?: Viewport | undefined;
  readonly colorScheme?: ColorScheme | undefined;
  readonly userAgentOverride?: string | undefined;
  readonly recordVideoDir?: string | undefined;
};

export type ContextOptions = {
  readonly viewport?: Viewport | undefined;
  readonly colorScheme?: ColorScheme | undefined;
  readonly userAgentOverride?: string | undefined;
  readonly recordVideoDir?: string | undefined;
};

export type ResolvedBrowserBinary = {
  readonly executablePath: string | null;
  readonly version: string | null;
};

export type BrowserEngineAdapter = {
  readonly kind: EngineKind;
  readonly supportsExtensions: boolean;
  readonly supportsNetworkIntercept: boolean;
  readonly supportsStealth: boolean;
  readonly detectBinary: (
    browsersDir: string,
  ) => Promise<ResolvedBrowserBinary>;
  readonly launchSharedBrowser: (
    options: PoolLaunchOptions,
  ) => Promise<Browser>;
  readonly createIsolatedContext: (
    browser: Browser,
    options: ContextOptions,
  ) => Promise<BrowserContext>;
  readonly launchPersistentContext: (
    options: PersistentLaunchOptions,
  ) => Promise<BrowserContext>;
  readonly resolveLocator: (
    target: Page | Frame,
    input: {
      readonly ref?: string | undefined;
      readonly selector?: string | undefined;
    },
  ) => Locator;
};
