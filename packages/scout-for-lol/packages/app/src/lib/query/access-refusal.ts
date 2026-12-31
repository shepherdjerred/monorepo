import { z } from "zod";
import type { RouterOutputs } from "#src/lib/query/trpc.ts";

/** Why Scout turned an ordinary signed-in person away. */
export type AccessRefusal = NonNullable<
  Extract<RouterOutputs["explore"]["status"], { refusal?: unknown }>["refusal"]
>;

const REFUSAL_TEXT: Record<AccessRefusal, string> = {
  no_shared_server: "You don't share a server with Scout yet.",
  feature_disabled: "Not enabled for your servers yet.",
  servers_unavailable: "Scout can't reach your servers right now.",
};

const RefusalErrorSchema = z.object({
  data: z.object({
    accessRefusal: z.enum([
      "no_shared_server",
      "feature_disabled",
      "servers_unavailable",
    ]),
  }),
});

const DiscordLinkErrorSchema = z.object({
  data: z.object({ discordLinkRequired: z.literal(true) }),
});

/** Whether a read failed because the account has no Discord. */
export function needsDiscord(error: unknown): boolean {
  return DiscordLinkErrorSchema.safeParse(error).success;
}

export function refusalText(refusal: AccessRefusal): string {
  return REFUSAL_TEXT[refusal];
}

/** Why a failed read was refused, or null when it failed some other way. */
export function accessRefusalIn(error: unknown): AccessRefusal | null {
  const parsed = RefusalErrorSchema.safeParse(error);
  return parsed.success ? parsed.data.data.accessRefusal : null;
}

/** What to say about a failed read: why access was refused, or `fallback`. */
export function refusalLead(error: unknown, fallback: string): string {
  const refusal = accessRefusalIn(error);
  return refusal === null ? fallback : refusalText(refusal);
}
