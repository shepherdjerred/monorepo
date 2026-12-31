import type { PrismaClient } from "#prisma/client.ts";
import {
  caseId,
  type IngressResult,
} from "@shepherdjerred/ops-model/support/contract.ts";
import {
  tsmcHistoryScope,
  TsmcHistoryScopeSchema,
} from "@shepherdjerred/ops-model/support/tsmc.ts";
import { z } from "zod";
import {
  lockScope,
  recordEvent,
  signature,
  SupportStoreError,
} from "./primitives.ts";
import { sourceEventKey } from "./scout-receipts.ts";
import { isTsmcSystemReporter, prepareTsmcCases } from "./tsmc-cases.ts";
import { TsmcStaffEvidenceSchema } from "./tsmc-snapshot.ts";

const fields = TsmcStaffEvidenceSchema.shape.ticket.shape;
export const TsmcNativeIntakeSchema = TsmcHistoryScopeSchema.extend({
  reporter: fields.reporter.toLowerCase(),
  category: fields.category,
  summary: fields.summary,
  ticketNumber: fields.id,
  createdMillis: fields.created_ms,
  requester: z.string().trim().min(1).max(100),
  location: z
    .strictObject({
      world: z.string().trim().min(1).max(100),
      x: z.int(),
      y: z.int(),
      z: z.int(),
    })
    .optional(),
}).strict();

type NativeIntake = z.output<typeof TsmcNativeIntakeSchema>;

function nativeCase(input: NativeIntake) {
  const {
    environment,
    server,
    reporter,
    category,
    summary,
    ticketNumber,
    createdMillis,
    location,
  } = input;
  const prepared = prepareTsmcCases({
    version: 1,
    environment,
    server,
    comments: [],
    triages: [],
    duplicates: [],
    decisions: [],
    tickets: [
      {
        id: ticketNumber,
        reporter,
        category,
        summary,
        server,
        status: "open",
        priority: "normal",
        world: location?.world ?? null,
        x: location?.x ?? null,
        y: location?.y ?? null,
        z: location?.z ?? null,
        claimer: null,
        created_ms: createdMillis,
        updated_ms: createdMillis,
      },
    ],
  })[0];
  if (prepared === undefined)
    throw new Error("Missing prepared Minecraft ticket");
  return prepared;
}

/** Files a native ticket from a server-reserved number and original creation time. */
export async function ingestTsmcNative(
  db: PrismaClient,
  input: NativeIntake,
): Promise<IngressResult> {
  const { environment, server, ticketNumber } = input;
  const prepared = nativeCase(input);
  const key = sourceEventKey(
    "tsmc",
    environment,
    "minecraft",
    prepared.case.conversationId,
  );
  const expected = signature(input);
  return db.$transaction(async (tx) => {
    await lockScope(tx, tsmcHistoryScope(input));
    const receipt = await tx.supportSourceEvent.findUnique({ where: { key } });
    if (receipt !== null) {
      if (receipt.caseNumber === null) return { deleted: true };
      if (receipt.signature !== expected) {
        throw new SupportStoreError(
          "CONFLICT",
          "The Minecraft ticket reservation has a different payload",
        );
      }
      return { id: caseId(receipt.caseNumber), revision: receipt.revision };
    }
    const staged = await tx.supportTsmcImportReceipt.findUnique({
      where: { environment_server: { environment, server } },
      select: { server: true },
    });
    if (staged === null) {
      throw new SupportStoreError(
        "CONFLICT",
        "TSMC history import is incomplete",
      );
    }
    if (
      (await tx.supportTsmcHistory.count({
        where: { environment, server, legacyNumber: ticketNumber },
      })) !== 0
    ) {
      throw new SupportStoreError(
        "CONFLICT",
        "The Minecraft ticket number is already in use",
      );
    }
    const system = isTsmcSystemReporter(input.reporter);
    const row = await tx.supportCase.create({
      data: {
        ...prepared.case,
        requester: system ? prepared.case.requester : input.requester,
        tsmcHistory: { create: prepared.history },
      },
      select: { number: true, revision: true },
    });
    await tx.supportSourceEvent.create({
      data: {
        key,
        signature: expected,
        caseNumber: row.number,
        revision: row.revision,
      },
    });
    return recordEvent(tx, {
      ...row,
      type: "created",
      actor: "adapter:minecraft",
    });
  });
}
