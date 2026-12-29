import os from "node:os";
import path from "node:path";
import { createBrowserClient } from "@shepherdjerred/browser/client";

const DEFAULT_LIST_TIMEOUT_MS = 2500;
const DEFAULT_SCREENSHOT_CLIENT_TIMEOUT_MS = 10_000;
const SCREENSHOT_RPC_TIMEOUT_MS = 8000;
const JPEG_QUALITY = 80;
const MAX_LIVE_TABS = 12;
const TAB_ID_PATTERN = /^[\w.-]{1,80}$/u;
const SECRET_LOCKED_REASON = "Tab is secret-locked during credential autofill";

export type LiveBrowserTab = {
  readonly tabId: string;
  readonly sessionId: string;
  readonly agentId: string | null;
  readonly profileName: string | null;
  readonly headed: boolean;
  readonly url: string;
  readonly title: string;
  readonly secretLocked: boolean;
  readonly lastActiveAt: string;
};

export type LiveBrowserState = {
  readonly available: boolean;
  readonly tabs: readonly LiveBrowserTab[];
};

export type BrowserScreenshotOutcome =
  | {
      readonly kind: "ok";
      readonly contentType: "image/png" | "image/jpeg";
      readonly bytes: Uint8Array;
      readonly width: number;
      readonly height: number;
    }
  | {
      readonly kind: "locked";
      readonly reason: string;
    }
  | {
      readonly kind: "not_found";
      readonly reason: string;
    }
  | {
      readonly kind: "unavailable";
      readonly reason: string;
    };

export type LiveBrowserSessionRecord = {
  readonly id: string;
  readonly agentId: string | null;
  readonly profileName: string | null;
  readonly headed: boolean;
};

export type LiveBrowserTabRecord = {
  readonly id: string;
  readonly sessionId: string;
  readonly profileName: string | null;
  readonly url: string;
  readonly title: string;
  readonly lastActiveAt: string;
};

type LiveBrowserScreenshotMutation = {
  readonly mutate: (input: {
    readonly tabId: string;
    readonly format?: "png" | "jpeg" | undefined;
    readonly quality?: number | undefined;
    readonly timeoutMs?: number | undefined;
  }) => Promise<{
    readonly format: "png" | "jpeg";
    readonly width: number;
    readonly height: number;
    readonly dataBase64: string;
  }>;
};

export type LiveBrowserClient = {
  readonly sessions: {
    readonly list: {
      readonly query: () => Promise<readonly LiveBrowserSessionRecord[]>;
    };
  };
  readonly tabs: {
    readonly list: {
      readonly query: () => Promise<readonly LiveBrowserTabRecord[]>;
    };
    readonly cleanStatus: {
      readonly query: (input: {
        readonly tabId: string;
      }) => Promise<{ readonly secretLocked: boolean }>;
    };
    readonly screenshot: LiveBrowserScreenshotMutation;
    readonly operatorPreviewScreenshot: LiveBrowserScreenshotMutation;
  };
};

export type LiveBrowserClientFactory = (
  timeoutMs?: number,
) => LiveBrowserClient;

function createDefaultBrowserClient(
  timeoutMs = DEFAULT_LIST_TIMEOUT_MS,
): LiveBrowserClient {
  return createBrowserClient({
    kind: "unix",
    socketPath: path.join(os.homedir(), ".toolkit", "browser", "daemon.sock"),
    timeoutMs,
  });
}

function isIrisOwnedTab(tab: {
  readonly agentId: string | null;
  readonly profileName: string | null;
}): boolean {
  return tab.agentId === "iris" || tab.profileName === "iris";
}

function compareTimestampDesc(a: string, b: string): number {
  const parsedA = Date.parse(a);
  const parsedB = Date.parse(b);
  if (
    parsedB !== parsedA &&
    Number.isFinite(parsedA) &&
    Number.isFinite(parsedB)
  ) {
    return parsedB - parsedA;
  }
  return b.localeCompare(a);
}

function comparePairedTabs(
  a: Omit<LiveBrowserTab, "secretLocked">,
  b: Omit<LiveBrowserTab, "secretLocked">,
): number {
  const aIris = isIrisOwnedTab(a);
  const bIris = isIrisOwnedTab(b);
  if (aIris !== bIris) return aIris ? -1 : 1;
  return compareTimestampDesc(a.lastActiveAt, b.lastActiveAt);
}

function readStringProperty(target: object, key: string): string | undefined {
  if (!(key in target)) return undefined;
  const value: unknown = Reflect.get(target, key);
  return typeof value === "string" ? value : undefined;
}

function extractErrorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  if ("data" in error) {
    const data: unknown = Reflect.get(error, "data");
    if (typeof data === "object" && data !== null) {
      const nested = readStringProperty(data, "code");
      if (nested !== undefined) return nested;
    }
  }
  return readStringProperty(error, "code");
}

function extractErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return "";
}

function classifyScreenshotError(
  error: unknown,
): Exclude<BrowserScreenshotOutcome, { readonly kind: "ok" }> {
  const message = extractErrorMessage(error);
  const lower = message.toLowerCase();
  const code = extractErrorCode(error);

  if (code === "FORBIDDEN" || lower.includes("secret-locked")) {
    return { kind: "locked", reason: SECRET_LOCKED_REASON };
  }
  if (code === "NOT_FOUND" || lower.includes("not found")) {
    return {
      kind: "not_found",
      reason: message.length > 0 ? message : "Browser tab not found",
    };
  }
  return {
    kind: "unavailable",
    reason: message.length > 0 ? message : "Browser daemon unavailable",
  };
}

function decodeBase64ToBytes(dataBase64: string): Uint8Array<ArrayBuffer> {
  const buffer = Buffer.from(dataBase64, "base64");
  const bytes = new Uint8Array(buffer.byteLength);
  bytes.set(buffer);
  return bytes;
}

export async function listLiveBrowserTabs(options?: {
  readonly fixtureMode?: boolean | undefined;
  readonly clientFactory?: LiveBrowserClientFactory | undefined;
}): Promise<LiveBrowserState> {
  if (options?.fixtureMode === true) {
    return { available: false, tabs: [] };
  }
  const makeClient = options?.clientFactory ?? createDefaultBrowserClient;
  try {
    const client = makeClient(DEFAULT_LIST_TIMEOUT_MS);
    const [sessions, rawTabs] = await Promise.all([
      client.sessions.list.query(),
      client.tabs.list.query(),
    ]);
    const sessionsById = new Map(
      sessions.map((session) => [session.id, session]),
    );
    const paired = rawTabs
      .map((tab) => {
        const session = sessionsById.get(tab.sessionId);
        return {
          tabId: tab.id,
          sessionId: tab.sessionId,
          agentId: session?.agentId ?? null,
          profileName: session?.profileName ?? tab.profileName ?? null,
          headed: session?.headed ?? false,
          url: tab.url,
          title: tab.title,
          lastActiveAt: tab.lastActiveAt,
        };
      })
      .toSorted(comparePairedTabs)
      .slice(0, MAX_LIVE_TABS);

    const statusResults = await Promise.allSettled(
      paired.map((tab) => client.tabs.cleanStatus.query({ tabId: tab.tabId })),
    );
    const tabs: LiveBrowserTab[] = paired.map((tab, index) => {
      const settled = statusResults[index];
      const secretLocked =
        settled?.status === "fulfilled" && settled.value.secretLocked;
      return { ...tab, secretLocked };
    });
    return { available: true, tabs };
  } catch {
    return { available: false, tabs: [] };
  }
}

export async function captureLiveTabScreenshot(options: {
  readonly tabId: string;
  readonly format?: "png" | "jpeg" | undefined;
  readonly fixtureMode?: boolean | undefined;
  readonly clientFactory?: LiveBrowserClientFactory | undefined;
}): Promise<BrowserScreenshotOutcome> {
  if (options.fixtureMode === true) {
    return {
      kind: "unavailable",
      reason: "Browser live preview disabled in fixture mode",
    };
  }
  if (!TAB_ID_PATTERN.test(options.tabId)) {
    return { kind: "not_found", reason: "Invalid tab ID" };
  }
  const format = options.format ?? "png";
  const makeClient = options.clientFactory ?? createDefaultBrowserClient;
  try {
    const client = makeClient(DEFAULT_SCREENSHOT_CLIENT_TIMEOUT_MS);
    const result = await client.tabs.operatorPreviewScreenshot.mutate({
      tabId: options.tabId,
      format,
      ...(format === "jpeg" ? { quality: JPEG_QUALITY } : {}),
      timeoutMs: SCREENSHOT_RPC_TIMEOUT_MS,
    });
    return {
      kind: "ok",
      contentType: result.format === "jpeg" ? "image/jpeg" : "image/png",
      bytes: decodeBase64ToBytes(result.dataBase64),
      width: result.width,
      height: result.height,
    };
  } catch (error: unknown) {
    return classifyScreenshotError(error);
  }
}
