import { scoutSupportAdapter } from "@shepherdjerred/ops-clients/support/scout.ts";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { retireFeedbackPrompt } from "#src/support/feedback-prompt-state.ts";
import configuration, { resolveEnvironment } from "#src/configuration.ts";
import { isPolicyEnabled } from "#src/configuration/flags.ts";
import {
  prisma,
  type Db,
  type ExtendedPrismaClient,
} from "#src/database/index.ts";
import { isScoutOperator } from "#src/operations/operator-allowlist.ts";
import {
  acceptSupportMessage,
  type SupportIntake,
} from "#src/support/conversations.ts";
import { SupportContextSchema } from "#src/support/context.ts";
import { scoutLegacySupportFrozen } from "#src/support/sender-throttle.ts";
import { DiscordScreenshotSchema } from "#src/support/screenshots.ts";

type IntakeMode = "legacy" | "central";
type IntakeState = IntakeMode | "paused";

const TokenSchema = z.string().min(32);
const DiscordAttachmentIdSchema = z.string().regex(/^\d{17,20}$/u);
const ReadyStatusSchema = z.object({ ready: z.literal(true) });
const SupportFailureSchema = z.object({
  data: z.object({
    code: z.enum(["BAD_REQUEST", "CONFLICT", "FORBIDDEN", "TOO_MANY_REQUESTS"]),
  }),
});

const refusalMessage = {
  BAD_REQUEST: "Support could not accept this report. Check its contents.",
  CONFLICT: "This submission has already been used. Start a new report.",
  FORBIDDEN: "You cannot send another support message right now.",
  TOO_MANY_REQUESTS: "Please wait a minute before sending more messages.",
} as const;

export async function scoutSupportIntakeMode(): Promise<IntakeState> {
  if (await isPolicyEnabled("scout_support_central_intake_enabled"))
    return "central";
  return resolveEnvironment() === "dev" ? "legacy" : "paused";
}

function intakePaused() {
  return new TRPCError({
    code: "SERVICE_UNAVAILABLE",
    message: "Scout Support intake is paused. Please try again later.",
  });
}

export async function requireScoutSupportIntake(): Promise<IntakeMode> {
  const mode = await scoutSupportIntakeMode();
  if (mode === "paused") throw intakePaused();
  return mode;
}

export async function scoutSupportHistoryMode(
  db: Db = prisma,
): Promise<IntakeMode> {
  const mode = await scoutSupportIntakeMode();
  // A paused central writer must not expose a legacy copy after requester erasure.
  if (mode === "central" || (await scoutLegacySupportFrozen(db)))
    return "central";
  if (mode === "legacy") return "legacy";
  throw notReady();
}

function notReady() {
  return new TRPCError({
    code: "SERVICE_UNAVAILABLE",
    message: "Scout Support is changing inboxes. Please try again later.",
  });
}

function centralIntakeError(error: unknown): TRPCError {
  if (error instanceof TRPCError) return error;
  const rejection = SupportFailureSchema.safeParse(error);
  if (!rejection.success) return notReady();
  const { code } = rejection.data.data;
  return new TRPCError({ code, message: refusalMessage[code] });
}

function centralSourceId(input: SupportIntake) {
  const sourceId =
    input.source === "WEB" ? input.submissionId : input.discordMessageId;
  if (sourceId === undefined)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "A retry identifier is required for this support submission.",
    });
  return sourceId;
}

async function recordCentralFeedbackSignals(
  tx: Db,
  input: SupportIntake,
  sourceId: string,
) {
  if (input.source === "WEB") {
    // Retire the feedback prompt without modifying the frozen inbox.
    await retireFeedbackPrompt(tx, input.discordId);
  }
  if (input.source === "DISCORD_MODAL" && !isScoutOperator(input.discordId)) {
    await tx.supportTouchpoint.createMany({
      data: {
        id: `submitted:${sourceId}`,
        surface: input.context?.matchId === undefined ? "HELP" : "REPORT",
        action: "SUBMITTED",
      },
      skipDuplicates: true,
    });
  }
}

type ScoutAdapter = ReturnType<typeof scoutSupportAdapter>;
type CentralRejection = Parameters<ScoutAdapter["rejectDm"]>[0];

async function withCentralIntake<T>(
  source: SupportIntake["source"],
  db: ExtendedPrismaClient,
  write: (tx: Db, adapter: ScoutAdapter) => Promise<T>,
): Promise<T> {
  const environment = resolveEnvironment();
  const token = TokenSchema.safeParse(Bun.env["SCOUT_SUPPORT_INTAKE_TOKEN"]);
  if (environment === "dev" || !token.success) throw notReady();
  const adapter = scoutSupportAdapter(environment, {
    url: "http://support.support.svc.cluster.local:7486",
    token: token.data,
    timeoutMs: 8000,
  });
  try {
    const status = await adapter.status(source);
    if (!ReadyStatusSchema.safeParse(status).success) throw notReady();
    return await db.$transaction(
      async (tx) => {
        // Keep the fence locked for the central write so a simultaneous
        // resume cannot make the legacy writer active during this request.
        await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;
        if (!(await scoutLegacySupportFrozen(tx))) throw notReady();
        return await write(tx, adapter);
      },
      { timeout: 15_000 },
    );
  } catch (error) {
    throw centralIntakeError(error);
  }
}

export function queueCentralDmRejection(
  input: CentralRejection,
  db: ExtendedPrismaClient,
) {
  return withCentralIntake(
    "DISCORD_DM",
    db,
    async (_tx, adapter) => await adapter.rejectDm(input),
  );
}

async function ingestCentral(input: SupportIntake, db: ExtendedPrismaClient) {
  const sourceId = centralSourceId(input);
  const context = SupportContextSchema.parse(input.context ?? {});
  return await withCentralIntake(input.source, db, async (tx, adapter) => {
    const { requesterId, receipt } = await adapter.ingest({
      discordId: input.discordId,
      requester: input.username ?? "Scout user",
      source: input.source,
      sourceId,
      body: input.body,
      context: { ...context, revision: configuration.gitSha },
      ...(input.rating === undefined ? {} : { rating: input.rating }),
      ...(input.attachmentIds === undefined
        ? {}
        : { attachmentIds: input.attachmentIds }),
      ...(input.discordAttachments === undefined
        ? {}
        : {
            discordAttachments: input.discordAttachments.map((file) => ({
              ...DiscordScreenshotSchema.parse(file),
              id: DiscordAttachmentIdSchema.parse(file.id),
            })),
          }),
    });
    if ("deleted" in receipt)
      throw new TRPCError({
        code: "CONFLICT",
        message: "This submission has been cleared. Start a new report.",
      });

    await recordCentralFeedbackSignals(tx, input, sourceId);
    return {
      mode: "central" as const,
      id: receipt.id,
      conversationId: requesterId,
    };
  });
}

export async function submitScoutSupportMessage(
  input: SupportIntake,
  options: { mode?: IntakeMode; db?: ExtendedPrismaClient } = {},
) {
  const mode = options.mode ?? (await requireScoutSupportIntake());
  const db = options.db ?? prisma;
  if (mode === "central") return await ingestCentral(input, db);
  if (resolveEnvironment() !== "dev") throw intakePaused();
  return { mode, ...(await acceptSupportMessage(input, db)) };
}
