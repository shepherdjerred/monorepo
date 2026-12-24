import { z } from "zod";
import {
  endpoint,
  IntegrationError,
  json,
  request,
  type FetchTransport,
} from "./http.ts";

const connection = z.object({
  baseUrl: z.url().refine((value) => {
    const url = new URL(value);
    return (
      ["http:", "https:"].includes(url.protocol) &&
      url.username === "" &&
      url.password === "" &&
      url.search === "" &&
      url.hash === ""
    );
  }),
  token: z.string().min(1).max(16_384),
});
/** The browser service profile that holds SubHD's cookies. */
export const SubtitleBrowserCredentialSchema = connection
  .extend({
    profileName: z.string().regex(/^[a-zA-Z0-9][\w.-]{0,63}$/u),
    // Stored credentials carry this marker; the provider form does not ask for it.
    protocol: z.literal("first-party").default("first-party"),
  })
  .strict();
export type SubtitleBrowserCredential = z.infer<
  typeof SubtitleBrowserCredentialSchema
>;

const Service = "subtitle-browser";

/** Starts the profile, or returns the session it already runs in. Never repeated after an uncertain response. */
export async function startSubtitleBrowserProfile(
  credential: SubtitleBrowserCredential,
  transport: FetchTransport,
  signal?: AbortSignal,
): Promise<string> {
  const deadline = AbortSignal.timeout(30_000);
  const response = await request(
    transport,
    Service,
    endpoint(
      credential.baseUrl,
      `v1/profiles/${encodeURIComponent(credential.profileName)}/start`,
    ),
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${credential.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ headed: false, extensions: true }),
      mutation: true,
      signal:
        signal === undefined ? deadline : AbortSignal.any([signal, deadline]),
    },
  );
  const started = z
    .object({ id: z.string().min(1) })
    .safeParse(await json(response, Service));
  if (!started.success) throw new IntegrationError(Service, "invalid-response");
  return started.data.id;
}

export function parseOpenedSubtitleTabId(raw: unknown): string {
  const parsed = z
    .object({
      tabId: z.string().min(1).optional(),
      id: z.string().min(1).optional(),
    })
    .parse(raw);
  const tabId = parsed.tabId ?? parsed.id;
  if (tabId === undefined)
    throw new IntegrationError(Service, "invalid-response");
  return tabId;
}
