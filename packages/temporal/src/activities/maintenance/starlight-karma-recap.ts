import { z } from "zod";

const DEFAULT_STARLIGHT_KARMA_BOT_URL =
  "http://starlight-karma-bot-metrics.starlight-karma-bot-prod.svc.cluster.local:8000";

const RecapRunResponseSchema = z.object({
  status: z.enum(["ok", "not_ready"]),
  ran: z.boolean(),
});

export type StarlightKarmaRecapResult = z.infer<typeof RecapRunResponseSchema>;

export async function triggerStarlightKarmaRecap(options?: {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly fetchFn?: typeof fetch;
}): Promise<StarlightKarmaRecapResult> {
  const env = options?.env ?? Bun.env;
  const fetchFn = options?.fetchFn ?? fetch;
  const configuredUrl = env["STARLIGHT_KARMA_BOT_URL"]?.trim();
  const baseUrl = (
    configuredUrl !== undefined && configuredUrl !== ""
      ? configuredUrl
      : DEFAULT_STARLIGHT_KARMA_BOT_URL
  ).replace(/\/+$/u, "");
  const response = await fetchFn(`${baseUrl}/internal/recaps/run`, {
    method: "POST",
    signal: AbortSignal.timeout(30_000),
  });
  if (response.status === 503) {
    return { status: "not_ready", ran: false };
  }
  if (!response.ok) {
    throw new Error(
      `Starlight Karma Bot recap trigger failed with HTTP ${String(response.status)}`,
    );
  }
  const body: unknown = await response.json();
  return RecapRunResponseSchema.parse(body);
}

export const starlightKarmaRecapActivities = { triggerStarlightKarmaRecap };
export type StarlightKarmaRecapActivities =
  typeof starlightKarmaRecapActivities;
