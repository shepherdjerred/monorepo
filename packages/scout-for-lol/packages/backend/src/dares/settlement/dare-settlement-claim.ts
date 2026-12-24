import { pendingDareCalloutRefresh } from "#src/dares/presentation/dare-callout-refresh-state.ts";
import type { Db } from "#src/database/index.ts";
import type { DiscordGuildId } from "@scout-for-lol/data";
import type { RiotMatchId } from "@scout-for-lol/domain/identity/brands.ts";

type DareTerminalResolution = "achieved" | "unachieved" | "voided";

export async function claimActiveDareSettlement(
  tx: Db,
  input: {
    dareId: number;
    serverId: DiscordGuildId;
    value: boolean | null;
    proof: unknown;
    now: Date;
    /** The match this settlement happened on, if it was a match's. */
    matchId?: RiotMatchId | undefined;
  },
): Promise<DareTerminalResolution> {
  const resolution =
    input.value === true
      ? "achieved"
      : input.value === false
        ? "unachieved"
        : "voided";
  const settled = await tx.dare.updateMany({
    where: { id: input.dareId, serverId: input.serverId, dareState: "active" },
    data: {
      dareState: resolution,
      settledAt: input.now,
      settledMatchId: input.matchId ?? null,
      finalValue: input.value,
      proofJson: input.proof === null ? null : JSON.stringify(input.proof),
      voidReason: input.value === null ? "missing_evidence" : null,
      ...pendingDareCalloutRefresh(),
    },
  });
  if (settled.count !== 1) {
    throw new Error(
      `Dare ${input.dareId.toString()} lost its settlement claim.`,
    );
  }
  return resolution;
}
