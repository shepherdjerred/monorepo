import type { BrowserContext, Frame, Page } from "patchright-core";
import type { FailedRequest, ReportStep } from "#contract/report-schemas.ts";
import type {
  ConsoleEntry,
  IdpiBlockMode,
  NetworkEntry,
  PageErrorEntry,
  ScopeName,
} from "#contract/schemas.ts";
import type { BrowserEngineAdapter } from "#engine/adapter.ts";
import type { BrowserCapability, NavigationPolicy } from "#security/policy.ts";

export type ElementAddress = {
  readonly backendNodeId: number;
  readonly frameId: string;
};

/**
 * Element refs of one document. An element keeps its ref across snapshots of
 * the same document, and only the latest snapshot's refs can be used.
 */
export type AccessibilityRefs = {
  readonly loaderId: string;
  readonly epoch: string;
  readonly assigned: Map<number, string>;
  nextRef: number;
  current: ReadonlyMap<string, ElementAddress>;
};

export type ManagedTab = {
  readonly id: string;
  readonly sessionId: string;
  readonly profileName: string | null;
  readonly page: Page;
  activeFrame: Frame | null;
  lastSnapshotText: string | undefined;
  /** What each ref of the latest snapshot names, such as `button "Save"`. */
  refLabels: ReadonlyMap<string, string>;
  /** Refs of the last accessibility snapshot; null while refs are ARIA refs. */
  accessibility: AccessibilityRefs | null;
  readonly consoleLog: ConsoleEntry[];
  readonly pageErrors: PageErrorEntry[];
  readonly networkLog: NetworkEntry[];
  /** What was done to the tab, and what the page failed to load. */
  readonly steps: ReportStep[];
  readonly failedRequests: FailedRequest[];
  readonly createdAt: string;
  lastActiveAt: number;
};

export type SecretSessionState = {
  evalTainted: boolean;
  initScriptTainted: boolean;
  secretLocked: boolean;
  readonly redactedSecrets: Set<string>;
  readonly fillLocks: Map<string, Promise<void>>;
};

export type SecretFillConfig = {
  readonly fillSocketPath: string;
  readonly tokenPath: string;
  /** Test-only flag allowing http://127.0.0.1 / http://localhost in automated integration tests. */
  readonly allowInsecureLocalhostForTest?: boolean | undefined;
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
  readonly secretState: SecretSessionState;
  readonly createdAt: string;
  lastActiveAt: number;
  readonly ttlMs: number;
};

export type OwnedTab = {
  readonly tab: ManagedTab;
  readonly session: ManagedSession;
};

export type BrowserManagerOptions = {
  readonly host?: string | undefined;
  readonly hostKind?: "cluster" | "workstation" | undefined;
  readonly profilesDir: string;
  readonly extensionsDir: string;
  readonly browsersDir: string;
  readonly recordingsDir: string;
  readonly reportsDir: string;
  readonly failureReportsEnabled?: boolean | undefined;
  readonly onReportSaveError?: ((error: unknown) => void) | undefined;
  readonly extensionsManifestPath?: string | undefined;
  readonly adapter?: BrowserEngineAdapter | undefined;
  readonly idpiMode?: IdpiBlockMode | undefined;
  readonly extraTrustedDomains?: readonly string[] | undefined;
  readonly navigationPolicy?: NavigationPolicy | undefined;
  readonly capabilityOverrides?: Readonly<
    Partial<Record<BrowserCapability, boolean>>
  >;
  readonly secretFill?: SecretFillConfig | undefined;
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

/**
 * A refused or failed operation the caller must be able to tell apart. For
 * actions, `dispatched` says whether input may have reached the page: `false`
 * is a promise that the page saw no click, key, or text.
 */
export class BrowserOperationError extends Error {
  readonly code: string;
  readonly status: 400 | 404 | 409 | 422 | 500;
  readonly retryable: boolean;
  readonly dispatched: boolean | undefined;
  readonly details: Readonly<Record<string, unknown>> | undefined;

  constructor(options: {
    readonly code: string;
    readonly status: 400 | 404 | 409 | 422 | 500;
    readonly message: string;
    readonly retryable?: boolean;
    readonly dispatched?: boolean;
    readonly details?: Readonly<Record<string, unknown>>;
    readonly cause?: unknown;
  }) {
    super(options.message, { cause: options.cause });
    this.name = "BrowserOperationError";
    this.code = options.code;
    this.status = options.status;
    this.retryable = options.retryable ?? false;
    this.dispatched = options.dispatched;
    this.details = options.details;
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
