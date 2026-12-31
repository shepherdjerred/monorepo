import type { DiscordAccountId } from "@scout-for-lol/domain/identity/discord.ts";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  type ScreenshotUploadSchema,
  storeScreenshotObject,
  validateScreenshot,
} from "#src/support/screenshots.ts";
import {
  readyScoutWebAdapter,
  withFrozenScoutSupportSender,
} from "#src/support/central-support.ts";

const errorCopy = {
  CONFLICT: "That screenshot request has already been used.",
  FORBIDDEN: "This conversation is muted.",
  NOT_FOUND: "Screenshot not found.",
  TOO_MANY_REQUESTS:
    "Attach or remove existing drafts, or wait a minute before uploading more screenshots.",
} as const;

const ScreenshotErrorSchema = z.object({
  data: z.object({
    code: z.enum(["CONFLICT", "FORBIDDEN", "NOT_FOUND", "TOO_MANY_REQUESTS"]),
  }),
});

function unavailable() {
  return new TRPCError({
    code: "SERVICE_UNAVAILABLE",
    message: "Scout's screenshot storage is temporarily unavailable.",
  });
}

async function centralScreenshotClient(discordId: DiscordAccountId) {
  const adapter = await readyScoutWebAdapter(unavailable);
  return adapter.attachments(discordId);
}

type Client = Awaited<ReturnType<typeof centralScreenshotClient>>;

async function useCentralScreenshots<T>(
  discordId: DiscordAccountId,
  operate: (ctx: Client) => Promise<T>,
): Promise<T> {
  try {
    return await operate(await centralScreenshotClient(discordId));
  } catch (error) {
    if (error instanceof TRPCError) throw error;
    const rejected = ScreenshotErrorSchema.safeParse(error);
    if (!rejected.success) throw unavailable();
    const { code } = rejected.data.data;
    throw new TRPCError({ code, message: errorCopy[code] });
  }
}

async function writeCentralScreenshot<T>(
  discordId: DiscordAccountId,
  operate: (ctx: Client) => Promise<T>,
): Promise<T> {
  return await useCentralScreenshots(discordId, (ctx) =>
    withFrozenScoutSupportSender(discordId, () => operate(ctx), unavailable),
  );
}

export async function uploadCentralScreenshot(
  discordId: DiscordAccountId,
  { id, name, contentType, base64 }: z.output<typeof ScreenshotUploadSchema>,
) {
  const bytes = Buffer.from(base64, "base64");
  validateScreenshot(bytes, contentType);
  const digest = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  return await writeCentralScreenshot(discordId, async ({ client, owner }) => {
    const { objectKey, stored } = await client.reserve.mutate({
      ...owner,
      id,
      name,
      contentType,
      digest,
      size: bytes.length,
    });
    if (stored) return { id };
    await storeScreenshotObject(
      objectKey,
      bytes,
      contentType,
      AbortSignal.timeout(20_000),
    );
    return await client.complete.mutate({ ...owner, id, objectKey });
  });
}

export function removeCentralScreenshot(
  discordId: DiscordAccountId,
  id: string,
) {
  return writeCentralScreenshot(discordId, ({ client, owner }) =>
    client.remove.mutate({ ...owner, id }),
  );
}

export function retryCentralScreenshot(
  discordId: DiscordAccountId,
  id: string,
) {
  return writeCentralScreenshot(discordId, ({ client, owner }) =>
    client.retry.mutate({ ...owner, id }),
  );
}

export function findCentralScreenshot(
  discordId: DiscordAccountId,
  id: string,
  operator: boolean,
  caseId?: string,
) {
  return useCentralScreenshots(discordId, ({ client, owner }) =>
    client.download.query({ ...owner, id, operator, caseId }),
  );
}
