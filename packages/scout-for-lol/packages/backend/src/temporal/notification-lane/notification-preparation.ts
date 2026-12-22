import {
  ArenaMatchSchema,
  ClassicMatchSchema,
  CompletedMatchSchema,
  LoadingScreenDataSchema,
  type DiscordGuildId,
} from "@scout-for-lol/data";
import { defineVersionedCodec } from "@scout-for-lol/domain/codec/versioned.ts";
import {
  RiotMatchIdSchema,
  type RiotMatchId,
} from "@scout-for-lol/domain/identity/brands.ts";
import {
  ReceiptKindSchema,
  type ReceiptKind,
} from "@scout-for-lol/domain/match-processing/states.ts";
import { z } from "zod";
import { prisma } from "#src/database/index.ts";
import { listReceipts } from "#src/database/durable/receipt-repository.ts";
import { UndeliverableContentError } from "#src/temporal/notification/undeliverable-content.ts";
import {
  ScoutReportComponentsSchema,
  ScoutUnsupportedQueueNoticeSchema,
} from "#src/temporal/notification-lane/notification-receipts.ts";

export type PrematchPresentation = {
  readonly guildId: DiscordGuildId;
  readonly clashEnabled: boolean;
};

const PostmatchPreparationSchema = z.discriminatedUnion("artifact", [
  z.strictObject({
    artifact: z.literal("postmatch"),
    riotMatchId: RiotMatchIdSchema,
    model: z.union([
      CompletedMatchSchema,
      ArenaMatchSchema,
      ClassicMatchSchema,
    ]),
    content: z.string().min(1),
    components: ScoutReportComponentsSchema,
  }),
  ScoutUnsupportedQueueNoticeSchema,
]);
export const PrematchFallbackEmbedSchema = z.strictObject({
  title: z.string().min(1),
  description: z.string(),
  color: z.int(),
  timestamp: z.iso.datetime(),
  fields: z.array(
    z.strictObject({
      name: z.string().min(1),
      value: z.string().min(1),
      inline: z.boolean(),
    }),
  ),
});
const PrematchPreparationSchema = z.strictObject({
  artifact: z.literal("prematch"),
  riotMatchId: RiotMatchIdSchema,
  message: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("loading-screen"),
      data: LoadingScreenDataSchema,
      content: z.string(),
    }),
    z.strictObject({
      kind: z.literal("text"),
      embed: PrematchFallbackEmbedSchema,
    }),
  ]),
});

const postmatchCodec = defineVersionedCodec({
  kind: "scout-postmatch-notification-preparation",
  version: 1,
  schema: PostmatchPreparationSchema,
});
const prematchCodec = defineVersionedCodec({
  kind: "scout-prematch-notification-preparation",
  version: 1,
  schema: PrematchPreparationSchema,
});

export type PostmatchPreparation = z.infer<typeof PostmatchPreparationSchema>;
export type PrematchPreparation = z.infer<typeof PrematchPreparationSchema>;

class InvalidNotificationPreparationError extends UndeliverableContentError {
  constructor(riotMatchId: RiotMatchId, cause?: unknown) {
    super(`Invalid notification preparation for ${riotMatchId}`, { cause });
    this.name = "InvalidNotificationPreparationError";
  }
}

const POSTMATCH_RECEIPT = ReceiptKindSchema.parse(
  "v2-notification-prepare-postmatch",
);
const PREMATCH_RECEIPT = ReceiptKindSchema.parse(
  "v2-notification-prepare-prematch",
);
const PREMATCH_CLASH_RECEIPT = ReceiptKindSchema.parse(
  "v2-notification-prepare-prematch-guild-clash",
);
const PREMATCH_ORDINARY_RECEIPT = ReceiptKindSchema.parse(
  "v2-notification-prepare-prematch-guild-ordinary",
);

export function notificationPreparationKind(
  kind: "postmatch" | "prematch",
  presentation?: PrematchPresentation,
) {
  if (kind === "postmatch") return POSTMATCH_RECEIPT;
  if (presentation === undefined) return PREMATCH_RECEIPT;
  return presentation.clashEnabled
    ? PREMATCH_CLASH_RECEIPT
    : PREMATCH_ORDINARY_RECEIPT;
}

export function notificationPreparationScope(guildId: DiscordGuildId): {
  readonly kind: "guild";
  readonly guildId: DiscordGuildId;
} {
  return { kind: "guild", guildId };
}

export function serializeNotificationPreparation(
  preparation: PostmatchPreparation | PrematchPreparation,
) {
  return preparation.artifact === "prematch"
    ? prematchCodec.serialize(preparation)
    : postmatchCodec.serialize(preparation);
}

async function readPreparation(
  riotMatchId: RiotMatchId,
  receiptKind: ReceiptKind,
  guildId?: DiscordGuildId,
): Promise<string | null> {
  const receipts = await listReceipts(prisma, { matchId: riotMatchId });
  const row = receipts.find(({ receipt }) => {
    if (receipt.kind !== receiptKind) return false;
    return guildId === undefined
      ? receipt.scope.kind === "global"
      : receipt.scope.kind === "guild" && receipt.scope.guildId === guildId;
  });
  if (row === undefined) return null;
  if (row.evidence === null) {
    throw new InvalidNotificationPreparationError(riotMatchId);
  }
  return row.evidence;
}

function parsePreparation<Preparation extends { riotMatchId: RiotMatchId }>(
  evidence: string | null,
  riotMatchId: RiotMatchId,
  parse: (input: unknown) => Preparation,
): Preparation | null {
  if (evidence === null) return null;
  let preparation: Preparation;
  try {
    preparation = parse(JSON.parse(evidence));
  } catch (error) {
    throw new InvalidNotificationPreparationError(riotMatchId, error);
  }
  if (preparation.riotMatchId !== riotMatchId) {
    throw new InvalidNotificationPreparationError(riotMatchId);
  }
  return preparation;
}

/** Read a guild-scoped postmatch preparation (`guildId` required). */
export async function readPostmatchPreparation(
  riotMatchId: RiotMatchId,
  guildId: DiscordGuildId,
): Promise<PostmatchPreparation | null> {
  const evidence = await readPreparation(
    riotMatchId,
    POSTMATCH_RECEIPT,
    guildId,
  );
  return parsePreparation(evidence, riotMatchId, postmatchCodec.parse);
}

/**
 * Read-only legacy fallback for pre-deploy in-flight postmatch intents that
 * were prepared globally. There is intentionally no writer for global receipts.
 */
export async function readLegacyGlobalPostmatchPreparation(
  riotMatchId: RiotMatchId,
): Promise<PostmatchPreparation | null> {
  const evidence = await readPreparation(riotMatchId, POSTMATCH_RECEIPT);
  return parsePreparation(evidence, riotMatchId, postmatchCodec.parse);
}

/** Read a guild-scoped prematch preparation (`presentation` required). */
export async function readPrematchPreparation(
  riotMatchId: RiotMatchId,
  presentation: PrematchPresentation,
): Promise<PrematchPreparation | null> {
  const evidence = await readPreparation(
    riotMatchId,
    notificationPreparationKind("prematch", presentation),
    presentation.guildId,
  );
  return parsePreparation(evidence, riotMatchId, prematchCodec.parse);
}

/**
 * Read-only legacy fallback for pre-deploy in-flight prematch intents that
 * were prepared globally. There is intentionally no writer for global receipts.
 */
export async function readLegacyGlobalPrematchPreparation(
  riotMatchId: RiotMatchId,
): Promise<PrematchPreparation | null> {
  const evidence = await readPreparation(riotMatchId, PREMATCH_RECEIPT);
  return parsePreparation(evidence, riotMatchId, prematchCodec.parse);
}
