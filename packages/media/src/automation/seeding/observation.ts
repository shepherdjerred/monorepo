import type { Prisma } from "#generated/prisma/client.ts";
import type { MediaAutomationContext } from "#automation/context.ts";
import type { TorrentObservation } from "#integrations/qbittorrent.ts";

export function seedingObservation(
  observed: Pick<
    TorrentObservation,
    "ratio" | "seeding_time" | "size" | "progress"
  >,
  owned: boolean,
) {
  return {
    ratio:
      observed.ratio.kind === "finite" ? observed.ratio.value : observed.ratio,
    seedingSeconds: observed.seeding_time,
    sizeBytes: observed.size,
    complete: observed.progress === 1,
    owned,
    dependenciesRemaining: false,
  };
}

export async function removeVerifiedSeedingTorrent(
  tx: Prisma.TransactionClient,
  context: Pick<MediaAutomationContext, "qbittorrent">,
  input: {
    torrentId: string;
    hash: string;
    operationId: string;
    attemptId: string;
    savePath: string;
    signal: AbortSignal;
    mutation: { started: boolean };
  },
): Promise<boolean> {
  input.signal.throwIfAborted();
  const existing = await context.qbittorrent.observe(input.hash, input.signal);
  if (existing === null) return false;
  input.mutation.started = true;
  await context.qbittorrent.remove(
    {
      hash: input.hash,
      operationId: input.operationId,
      attemptId: input.attemptId,
      savePath: input.savePath,
      deleteFiles: true,
    },
    input.signal,
  );
  input.signal.throwIfAborted();
  await tx.torrent.update({
    where: { id: input.torrentId },
    data: { state: "removed" },
  });
  return true;
}
