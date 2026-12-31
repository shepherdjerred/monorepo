import { cancellationSignal } from "@temporalio/activity";
import { z } from "zod";
import { supportModerationCredentials } from "./config.ts";

const BatchSchema = z.object({
  candidates: z.int().nonnegative(),
  processed: z.int().nonnegative(),
});

export async function drainSupportModeration() {
  const {
    SUPPORT_MODERATION_ORIGIN: origin,
    SUPPORT_MODERATION_WORKER_TOKEN: token,
  } = supportModerationCredentials();
  const response = await fetch(new URL("/internal/moderation/drain", origin), {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    redirect: "error",
    signal: AbortSignal.any([
      cancellationSignal(),
      AbortSignal.timeout(55_000),
    ]),
  });
  if (!response.ok)
    throw new Error(
      `Support moderation returned HTTP ${String(response.status)}`,
    );
  return BatchSchema.parse(await response.json());
}
