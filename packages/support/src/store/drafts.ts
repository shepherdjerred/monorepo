import type { PrismaClient } from "#prisma/client.ts";
import type { CodeDraftGenerator } from "#code-drafts/generate.ts";
import {
  caseNumber,
  ProductSchema,
  type DraftFromCodeSchema,
  type DraftSchema,
  type Principal,
  type WriteReceipt,
} from "@shepherdjerred/ops-model/support/contract.ts";
import type { z } from "zod";
import { caseScope } from "./case-records.ts";
import {
  replayWrite,
  requireOperator,
  SupportStoreError,
  writeCase,
} from "./primitives.ts";

type DraftFromCodeInput = z.output<typeof DraftFromCodeSchema>;
type DraftContent = Pick<
  z.output<typeof DraftSchema>,
  "body" | "topic" | "evidence"
>;

export async function draftFromCode(
  db: PrismaClient,
  actor: Principal,
  input: DraftFromCodeInput,
  generate: CodeDraftGenerator,
): Promise<WriteReceipt> {
  requireOperator(actor);
  const target = await db.supportCase.findFirst({
    where: { ...caseScope(actor), number: caseNumber(input.id) },
    select: {
      product: true,
      revision: true,
      state: true,
      requesterId: true,
      draft: { select: { caseNumber: true } },
    },
  });
  if (target === null) throw new SupportStoreError("NOT_FOUND", "No such case");
  const previous = await replayWrite(db, actor, "drafted", input);
  if (previous !== undefined) return previous;
  if (target.revision !== input.expectedRevision) {
    throw new SupportStoreError(
      "CONFLICT",
      "The case changed. Refresh before trying again",
    );
  }
  if (
    target.requesterId === null ||
    target.state === "resolved" ||
    target.draft !== null
  ) {
    throw new SupportStoreError(
      "CONFLICT",
      "Open a replyable case with no draft before drafting from code",
    );
  }
  const result = await generate(
    ProductSchema.parse(target.product),
    input.question,
  );
  if (result === null) {
    throw new SupportStoreError(
      "BAD_REQUEST",
      "The checkout did not provide enough evidence to draft a reply",
    );
  }
  return saveDraft(db, actor, input, {
    ...result,
    topic: input.question.slice(0, 120),
  });
}

export function saveDraft(
  db: PrismaClient,
  actor: Principal,
  input: z.output<typeof DraftSchema> | DraftFromCodeInput,
  content: DraftContent,
): Promise<WriteReceipt> {
  return writeCase(db, { actor, type: "drafted", input }, async (tx, row) => {
    if (row.requesterId === null) {
      throw new SupportStoreError(
        "CONFLICT",
        "This case has no verified reply destination",
      );
    }
    if (row.state === "resolved") {
      throw new SupportStoreError(
        "CONFLICT",
        "Reopen the case before drafting a reply",
      );
    }
    if (
      content.topic === undefined &&
      actor.role === "agent" &&
      row.product === "scout"
    ) {
      throw new SupportStoreError(
        "BAD_REQUEST",
        "Choose a generic Scout topic",
      );
    }
    const existing = await tx.supportDraft.findUnique({
      where: { caseNumber: row.number },
      select: { author: true },
    });
    if (
      existing !== null &&
      actor.role === "agent" &&
      existing.author !== actor.id
    ) {
      throw new SupportStoreError(
        "CONFLICT",
        "Another actor already has a draft",
      );
    }
    const draft = {
      body: content.body,
      author: actor.id,
      topic: content.topic ?? null,
      evidence: content.evidence,
      basedOnInboundRevision: row.lastInboundRevision,
    };
    await tx.supportDraft.upsert({
      where: { caseNumber: row.number },
      update: draft,
      create: { caseNumber: row.number, ...draft },
    });
  });
}
