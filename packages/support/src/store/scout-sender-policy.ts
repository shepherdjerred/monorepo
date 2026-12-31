import type { Prisma } from "#prisma/client.ts";
import type { Environment } from "@shepherdjerred/ops-model/support/contract.ts";
import { MAX_SCOUT_SCREENSHOTS } from "@shepherdjerred/ops-model/support/scout-attachments.ts";
import { SupportStoreError } from "./primitives.ts";

export async function lockScoutSenderPolicy(
  tx: Prisma.TransactionClient,
  key: { environment: Environment; requesterId: string },
) {
  const { environment, requesterId } = key;
  await tx.scoutSenderPolicy.createMany({
    data: { environment, requesterId },
    skipDuplicates: true,
  });
  await tx.$queryRaw`SELECT requester_id FROM scout_sender_policy
    WHERE environment = ${environment} AND requester_id = ${requesterId} FOR UPDATE`;
  return { environment_requesterId: { environment, requesterId } };
}

export async function consumeScoutUploadBudget(
  tx: Prisma.TransactionClient,
  key: { environment: string; requesterId: string },
  count: number,
  now: Date,
) {
  if (count === 0) return;
  const where = {
    environment_requesterId: {
      environment: key.environment,
      requesterId: key.requesterId,
    },
  };
  const policy = await tx.scoutSenderPolicy.findUniqueOrThrow({ where });
  if (policy.muted)
    throw new SupportStoreError("FORBIDDEN", "This conversation is muted");
  const cutoff = now.getTime() - 60_000;
  const recent = policy.uploadAt.filter((time) => time.getTime() >= cutoff);
  if (recent.length + count > MAX_SCOUT_SCREENSHOTS)
    throw new SupportStoreError(
      "TOO_MANY_REQUESTS",
      "Please wait a minute before sending more screenshots",
    );
  await tx.scoutSenderPolicy.update({
    where,
    data: {
      uploadAt: [...recent, ...Array.from({ length: count }, () => now)],
    },
  });
}
