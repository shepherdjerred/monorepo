import { DiscordAccountIdSchema } from "@scout-for-lol/data";
import type { supportAdapterClient } from "@shepherdjerred/ops-clients/support/client.ts";
import { prisma } from "#src/database/index.ts";
import { configuredScoutSupportDelivery } from "#src/support/central-support.ts";
import {
  deleteScreenshotObject,
  readDiscordImage,
  storeScreenshotObject,
  validateScreenshot,
} from "#src/support/screenshots.ts";
import {
  lockScoutSupportSender,
  scoutLegacySupportFrozen,
} from "#src/support/sender-throttle.ts";

type Queue = ReturnType<typeof supportAdapterClient>["scoutAttachments"];
type Job = NonNullable<Awaited<ReturnType<Queue["check"]["query"]>>>;
type Claim = NonNullable<Awaited<ReturnType<Queue["claim"]["mutate"]>>>;
type Outcome = Parameters<Queue["settle"]["mutate"]>[0]["outcome"];

async function storeAttachmentJob(
  job: Job,
  signal: AbortSignal,
): Promise<Outcome> {
  try {
    if (job.kind === "delete") {
      await deleteScreenshotObject(job.objectKey, signal);
      return { status: "deleted" };
    }
    if (job.exhausted) return { status: "failed" };
    const bytes = await readDiscordImage(job.sourceUrl, signal);
    validateScreenshot(bytes, job.contentType);
    await storeScreenshotObject(job.objectKey, bytes, job.contentType, signal);
    return {
      status: "stored",
      size: bytes.length,
      digest: new Bun.CryptoHasher("sha256").update(bytes).digest("hex"),
    };
  } catch {
    // The storage SDK and Discord URLs can carry private data.
    return { status: "retry" };
  }
}

async function drainAttachmentClaim(
  queue: Queue,
  environment: "beta" | "prod",
  claim: Claim,
  signal: AbortSignal,
): Promise<void> {
  const { objectKey, kind, attemptId, requesterId } = claim;
  if (!requesterId.startsWith("discord:"))
    throw new Error("Invalid Scout attachment requester");
  const discordId = DiscordAccountIdSchema.parse(
    requesterId.slice("discord:".length),
  );
  const attempt = { environment, objectKey, kind, attemptId };
  await prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;
      await lockScoutSupportSender(tx, discordId);
      if (!(await scoutLegacySupportFrozen(tx))) return;
      // A lease can expire or be revoked while waiting for this sender.
      const job = await queue.check.query(attempt, { signal });
      if (job === null) return;
      const outcome = await storeAttachmentJob(
        job,
        AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
      );
      await queue.settle.mutate({ ...attempt, outcome }, { signal });
    },
    { maxWait: 3000, timeout: 35_000 },
  );
}

export async function drainConfiguredScoutAttachments(
  cancellation: AbortSignal,
): Promise<void> {
  const delivery = configuredScoutSupportDelivery();
  if (delivery === undefined) return;
  const { adapter, environment } = delivery;
  const queue = adapter.scoutAttachments;
  const signal = AbortSignal.any([cancellation, AbortSignal.timeout(35_000)]);
  for (let index = 0; index < 25 && !signal.aborted; index += 1) {
    const claim = await queue.claim.mutate({ environment }, { signal });
    if (claim === null) return;
    await drainAttachmentClaim(queue, environment, claim, signal);
  }
}
