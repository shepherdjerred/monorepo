import type { BrowserContext, Frame, Page } from "patchright-core";
import type {
  ConsoleEntry,
  IdpiBlockMode,
  NetworkEntry,
  PageErrorEntry,
  ScopeName,
} from "#contract/schemas.ts";
import type { BrowserEngineAdapter } from "#engine/adapter.ts";
import type { BrowserCapability, NavigationPolicy } from "#security/policy.ts";

export type ManagedTab = {
  readonly id: string;
  readonly sessionId: string;
  readonly profileName: string | null;
  readonly page: Page;
  activeFrame: Frame | null;
  lastSnapshotText: string | undefined;
  readonly consoleLog: ConsoleEntry[];
  readonly pageErrors: PageErrorEntry[];
  readonly networkLog: NetworkEntry[];
  readonly createdAt: string;
  lastActiveAt: number;
};

export type ManagedSession = {
  readonly id: string;
  readonly agentId: string | null;
  readonly worktree: string | null;
  readonly scope: ScopeName;
  readonly engine: "chromium" | "firefox" | "webkit";
  readonly mode: "ephemeral-pool" | "persistent-profile";
  readonly profileName: string | null;
  readonly headed: boolean;
  readonly humanize: boolean;
  readonly extensionsLoaded: string[];
  readonly context: BrowserContext;
  readonly tempProfileDir: string | null;
  readonly recordVideoDir: string | null;
  readonly tabIds: Set<string>;
  readonly createdAt: string;
  lastActiveAt: number;
  readonly ttlMs: number;
};

export type BrowserManagerOptions = {
  readonly host?: string | undefined;
  readonly hostKind?: "cluster" | "workstation" | undefined;
  readonly profilesDir: string;
  readonly extensionsDir: string;
  readonly browsersDir: string;
  readonly recordingsDir: string;
  readonly extensionsManifestPath?: string | undefined;
  readonly adapter?: BrowserEngineAdapter | undefined;
  readonly idpiMode?: IdpiBlockMode | undefined;
  readonly extraTrustedDomains?: readonly string[] | undefined;
  readonly navigationPolicy?: NavigationPolicy | undefined;
  readonly capabilityOverrides?: Readonly<
    Partial<Record<BrowserCapability, boolean>>
  >;
  readonly maxEphemeralContexts?: number | undefined;
  readonly maxPersistentBrowsers?: number | undefined;
  readonly useXvfbForStealth?: boolean | undefined;
  readonly xvfbDisplay?: string | null | undefined;
  readonly onActivity?: (() => void) | undefined;
};

export class BrowserNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BrowserNotFoundError";
  }
}

export class BrowserIdpiBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BrowserIdpiBlockedError";
  }
}

export function pushBounded<T>(list: T[], item: T, max: number): void {
  list.push(item);
  if (list.length > max) {
    list.splice(0, list.length - max);
  }
}

export async function bestEffort(fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
  } catch {
    return;
  }
}
