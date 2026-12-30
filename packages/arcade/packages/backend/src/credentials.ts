import { z } from "zod";
import { isDiscordAuthRejection } from "@shepherdjerred/discord-stream-lifecycle/pool/selfbot-client";

const CredentialsSchema = z.strictObject({
  botToken: z.string().trim().min(1),
  applicationId: z.string().regex(/^\d+$/),
  streamingTokens: z
    .array(z.string().trim().min(1))
    .min(1)
    .refine((tokens) => new Set(tokens).size === tokens.length),
});

/** Credentials are bootstrap inputs; runtime behavior belongs in typed config. */
export function readCredentials(
  env: Readonly<Record<string, string | undefined>>,
) {
  let streamingTokens: unknown;
  try {
    streamingTokens = JSON.parse(env["DISCORD_STREAMING_TOKENS"] ?? "null");
  } catch {
    throw new Error(
      "DISCORD_STREAMING_TOKENS must be a JSON array of distinct tokens",
    );
  }
  const result = CredentialsSchema.safeParse({
    botToken: env["DISCORD_BOT_TOKEN"],
    applicationId: env["DISCORD_APPLICATION_ID"],
    streamingTokens,
  });
  // Validation errors must never contain a token or a raw credential input.
  if (!result.success)
    throw new Error(
      "Arcade requires a bot token, application ID, and distinct streaming tokens",
    );
  return result.data;
}

export async function startArcadePool(
  pool: {
    start: (allowEmptyOn?: (error: unknown) => boolean) => Promise<void>;
    size: () => number;
    userIds: () => ReadonlySet<string>;
  },
  excludedIds: Set<string>,
): Promise<boolean> {
  await pool.start(isDiscordAuthRejection);
  const size = pool.size();
  if (size === 0) {
    return false;
  }
  const ids = pool.userIds();
  if (ids.size !== size)
    throw new Error(
      "Arcade streaming pool contains duplicate Discord accounts",
    );
  for (const id of ids) excludedIds.add(id);
  return true;
}
