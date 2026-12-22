import { z } from "zod";

export type SportsBrowserProtocol = "first-party" | "pinchtab";

const IdentifierSchema = z.looseObject({
  id: z.string().optional(),
  instanceId: z.string().optional(),
});
const ProfileSchema = z.looseObject({
  id: z.string().min(1),
  name: z.string(),
});
const ProfilesSchema = z.array(ProfileSchema);
const InstanceSchema = z.looseObject({
  id: z.string().optional(),
  instanceId: z.string().optional(),
  profileName: z.string().optional(),
  status: z.string().optional(),
});
const InstancesSchema = z.union([
  z.array(InstanceSchema),
  z.looseObject({ instances: z.array(InstanceSchema) }),
]);
const SessionSchema = z.looseObject({
  id: z.string().min(1),
});
const TabSchema = z.looseObject({
  id: z.string().optional(),
  tabId: z.string().optional(),
});

export type SportsBrowserJsonFn = (
  path: string,
  signal: AbortSignal,
  options?: RequestInit,
) => Promise<unknown>;

export function sportsTabPrefix(protocol: SportsBrowserProtocol): string {
  return protocol === "first-party" ? "/v1/tabs" : "/tabs";
}

export async function startFirstPartySportsProfile(
  profileName: string,
  json: SportsBrowserJsonFn,
  signal: AbortSignal,
): Promise<string> {
  const started = SessionSchema.parse(
    await json(
      `/v1/profiles/${encodeURIComponent(profileName)}/start`,
      signal,
      {
        method: "POST",
        body: JSON.stringify({
          headed: false,
          extensions: true,
          viewport: { width: 1280, height: 720 },
        }),
      },
    ),
  );
  return started.id;
}

async function waitForPinchtabInstanceReady(
  startedId: string,
  json: SportsBrowserJsonFn,
  signal: AbortSignal,
): Promise<string> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    const rawState = InstancesSchema.parse(await json("/instances", signal));
    const current = Array.isArray(rawState) ? rawState : rawState.instances;
    const state = current.find(
      (instance) => (instance.instanceId ?? instance.id) === startedId,
    )?.status;
    if (state === "running") return startedId;
    if (state !== undefined && state !== "starting") {
      throw new Error("Sports browser instance stopped during startup");
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 250);
    });
  }
  throw new Error("Sports browser instance did not become ready");
}

export async function startPinchtabSportsInstance(
  profileName: string,
  json: SportsBrowserJsonFn,
  signal: AbortSignal,
): Promise<string> {
  const parsed = InstancesSchema.parse(await json("/instances", signal));
  const instances = Array.isArray(parsed) ? parsed : parsed.instances;
  const existing = instances.find(
    (instance) =>
      instance.profileName === profileName && instance.status === "running",
  );
  const existingId = existing?.instanceId ?? existing?.id;
  if (existingId !== undefined) return existingId;

  const profiles = ProfilesSchema.parse(await json("/profiles", signal));
  const profileId =
    profiles.find((item) => item.name === profileName)?.id ??
    ProfileSchema.parse(
      await json("/profiles", signal, {
        method: "POST",
        body: JSON.stringify({ name: profileName }),
      }),
    ).id;

  const started = IdentifierSchema.parse(
    await json(`/profiles/${encodeURIComponent(profileId)}/start`, signal, {
      method: "POST",
      body: JSON.stringify({
        headless: true,
        viewport: { width: 1280, height: 720 },
      }),
    }),
  );
  const startedId = started.instanceId ?? started.id;
  if (startedId === undefined || startedId.length === 0) {
    throw new Error("PinchTab did not return a browser instance id");
  }
  return await waitForPinchtabInstanceReady(startedId, json, signal);
}

export async function openSportsBrowserTab(options: {
  readonly protocol: SportsBrowserProtocol;
  readonly instanceId: string;
  readonly url: string;
  readonly json: SportsBrowserJsonFn;
  readonly signal: AbortSignal;
}): Promise<{ tabId: string }> {
  const { protocol, instanceId, url, json, signal } = options;
  const result =
    protocol === "first-party"
      ? await json("/v1/tabs/open", signal, {
          method: "POST",
          body: JSON.stringify({ sessionId: instanceId, url }),
        })
      : await json(
          `/instances/${encodeURIComponent(instanceId)}/tabs/open`,
          signal,
          {
            method: "POST",
            body: JSON.stringify({ url }),
          },
        );
  const parsedTab = TabSchema.parse(result);
  const tabId = parsedTab.tabId ?? parsedTab.id;
  if (tabId === undefined || tabId.length === 0) {
    throw new Error("Sports browser did not return a browser tab id");
  }
  return { tabId };
}
