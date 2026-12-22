import { PromotionBrowserHttpError } from "./browser-http-error.ts";
import {
  BrowserIdentifierSchema,
  InstancesSchema,
  ProfilesSchema,
} from "./browser-profile.ts";

export type PromotionBrowserProtocol = "first-party" | "pinchtab";

export type PromotionBrowserConnection = {
  readonly baseUrl: string;
  readonly token: string;
  readonly protocol: PromotionBrowserProtocol;
};

/**
 * Resolve the active browser endpoint for promotion activities.
 * Prefers the first-party cluster browser service when `BROWSER_INTERNAL_URL`
 * (or `BROWSER_URL`) and `BROWSER_TOKEN_TEMPORAL` are present, falling back to
 * legacy PinchTab until `browser/prod` is activated and PinchTab is retired.
 */
export function resolvePromotionBrowserConnection(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): PromotionBrowserConnection {
  const firstPartyUrl = (
    env["BROWSER_INTERNAL_URL"] ?? env["BROWSER_URL"]
  )?.trim();
  const firstPartyToken = env["BROWSER_TOKEN_TEMPORAL"]?.trim();
  if (
    firstPartyUrl !== undefined &&
    firstPartyToken !== undefined &&
    firstPartyUrl.length > 0 &&
    firstPartyToken.length > 0
  ) {
    return {
      baseUrl: firstPartyUrl.replace(/\/$/, ""),
      token: firstPartyToken,
      protocol: "first-party",
    };
  }
  const baseUrl = env["PINCHTAB_BASE_URL"]?.trim();
  const token = env["PINCHTAB_TOKEN"]?.trim();
  if (baseUrl === undefined || baseUrl.length === 0) {
    throw new Error(
      "BROWSER_INTERNAL_URL or PINCHTAB_BASE_URL is required for promotion",
    );
  }
  if (token === undefined || token.length === 0) {
    throw new Error(
      "BROWSER_TOKEN_TEMPORAL or PINCHTAB_TOKEN is required for promotion",
    );
  }
  return {
    baseUrl: baseUrl.replace(/\/$/, ""),
    token,
    protocol: "pinchtab",
  };
}

export async function openFirstPartyPromotionTab(input: {
  readonly profile: string;
  readonly temporaryProfile: boolean;
  readonly url: string;
  readonly initScript?: string;
  readonly json: (suffix: string, body?: unknown) => Promise<unknown>;
}): Promise<{ readonly sessionId: string; readonly tabId: string }> {
  const session = BrowserIdentifierSchema.parse(
    input.temporaryProfile
      ? await input.json("/v1/sessions", {
          engine: "chromium",
          headed: false,
          extensions: true,
        })
      : await input.json(
          `/v1/profiles/${encodeURIComponent(input.profile)}/start`,
          { headed: false, extensions: true },
        ),
  );
  const sessionId = session.id;
  if (sessionId === undefined || sessionId.length === 0) {
    throw new Error("First-party browser session start omitted session ID");
  }
  const opened = BrowserIdentifierSchema.parse(
    await input.json("/v1/tabs/open", {
      sessionId,
      url: input.url,
      ...(input.initScript === undefined
        ? {}
        : { initScript: input.initScript }),
    }),
  );
  const tabId = opened.tabId ?? opened.id;
  if (tabId === undefined || tabId.length === 0) {
    throw new Error("First-party browser tab open omitted tab ID");
  }
  return { sessionId, tabId };
}

export async function resolvePinchtabPromotionInstance(input: {
  readonly profile: string;
  readonly json: (suffix: string, body?: unknown) => Promise<unknown>;
}): Promise<{
  readonly instanceId: string;
  readonly preserveLastTab: boolean;
}> {
  const response = InstancesSchema.parse(await input.json("/instances"));
  const instances = Array.isArray(response) ? response : response.instances;
  const existing = instances.find((item) => item.profileName === input.profile);
  const preserveLastTab =
    existing?.mode === "headed" || existing?.headless === false;
  let instanceId = existing?.id;
  if (instanceId === undefined) {
    const started = BrowserIdentifierSchema.parse(
      await input.json(`/profiles/${encodeURIComponent(input.profile)}/start`, {
        headless: true,
      }),
    );
    instanceId = started.instanceId ?? started.id;
  }
  if (instanceId === undefined)
    throw new Error("Browser profile start omitted instance ID");
  const deadline = Date.now() + 15_000;
  for (;;) {
    try {
      await input.json(`/instances/${encodeURIComponent(instanceId)}/tabs`);
      return { instanceId, preserveLastTab };
    } catch (error: unknown) {
      if (
        !(error instanceof PromotionBrowserHttpError) ||
        error.status !== 503 ||
        Date.now() >= deadline
      )
        throw error;
      await Bun.sleep(250);
    }
  }
}

export async function openPinchtabPromotionTab(input: {
  readonly profileName: string;
  readonly url: string;
  readonly prepare: (
    name: string,
    profiles: { name: string }[],
    create: () => Promise<unknown>,
  ) => Promise<void>;
  readonly resolveInstance: (profile: string) => Promise<string>;
  readonly json: (suffix: string, body?: unknown) => Promise<unknown>;
}): Promise<string> {
  const response = ProfilesSchema.parse(await input.json("/profiles"));
  const profiles = Array.isArray(response) ? response : response.profiles;
  await input.prepare(input.profileName, profiles, () =>
    input.json("/profiles", { name: input.profileName }),
  );
  const instanceId = await input.resolveInstance(input.profileName);
  const opened = BrowserIdentifierSchema.parse(
    await input.json(`/instances/${encodeURIComponent(instanceId)}/tabs/open`, {
      url: input.url,
    }),
  );
  const tabId = opened.tabId ?? opened.id;
  if (tabId === undefined)
    throw new Error("Browser tab creation omitted tab ID");
  return tabId;
}

export async function closeFirstPartyPromotionSession(input: {
  readonly baseUrl: string;
  readonly token: string;
  readonly sessionId: string;
}): Promise<void> {
  const response = await fetch(
    `${input.baseUrl}/v1/sessions/${encodeURIComponent(input.sessionId)}`,
    {
      method: "DELETE",
      headers: { authorization: `Bearer ${input.token}` },
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (!response.ok && response.status !== 404) {
    throw new Error(
      `First-party browser session revoke HTTP ${String(response.status)}`,
    );
  }
}

export async function closeOwnedPromotionTab(input: {
  readonly tabId: string;
  readonly tabPath: string;
  readonly targetUrl: string;
  readonly preserveLastTab: boolean;
  readonly keepRedditTab: boolean;
  readonly instanceId: string | undefined;
  readonly listTabs: (
    signal: AbortSignal,
  ) => Promise<{ id?: string | undefined; tabId?: string | undefined }[]>;
  readonly request: (
    suffix: string,
    body: unknown,
    signal: AbortSignal,
  ) => Promise<Response>;
}): Promise<void> {
  const cleanupSignal = AbortSignal.timeout(10_000);
  if (input.preserveLastTab && input.instanceId !== undefined) {
    const tabs = await input.listTabs(cleanupSignal);
    if (tabs.length === 1 && (tabs[0]?.id ?? tabs[0]?.tabId) === input.tabId) {
      if (input.keepRedditTab) return;
      await input.request(
        `${input.tabPath}/navigate`,
        { url: input.targetUrl },
        cleanupSignal,
      );
      return;
    }
  }
  await input.request(`${input.tabPath}/close`, {}, cleanupSignal);
  const deadline = Date.now() + 5000;
  for (;;) {
    const remainingTabs = await input.listTabs(cleanupSignal);
    if (!remainingTabs.some((tab) => (tab.id ?? tab.tabId) === input.tabId))
      return;
    if (Date.now() >= deadline)
      throw new Error("Owned task tab did not finish closing");
    await Bun.sleep(50);
  }
}
