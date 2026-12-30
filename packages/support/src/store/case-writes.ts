import type { PrismaClient } from "#prisma/client.ts";
import type {
  ApproveSchema,
  ClaimSchema,
  CreateSchema,
  DiscardDraftSchema,
  DraftSchema,
  LinkSchema,
  NoteSchema,
  SuggestLinkSchema,
  TriageSchema,
  WriteCaseSchema,
  Principal,
  WriteReceipt,
} from "@shepherdjerred/ops-model/support/contract.ts";
import type { z } from "zod";
import {
  once,
  recordEvent,
  requireOperator,
  SupportStoreError,
  writeCase,
} from "./primitives.ts";
import { caseNumber } from "@shepherdjerred/ops-model/support/contract.ts";

export class CaseWrites {
  constructor(protected readonly db: PrismaClient) {}

  async create(
    actor: Principal,
    input: z.output<typeof CreateSchema>,
  ): Promise<WriteReceipt> {
    requireOperator(actor);
    return once(
      this.db,
      { actor, type: "created", input },
      async (tx, actorKey) => {
        const row = await tx.supportCase.create({
          data: {
            product: input.product,
            environment: "prod",
            channel: "manual",
            conversationId: crypto.randomUUID(),
            requester: input.requester,
            title: input.title,
            context: input.context,
            kind: input.kind,
            state: "investigating",
            messages: {
              create: {
                sequence: 1,
                kind: "inbound",
                body: input.body,
                author: input.requester,
              },
            },
          },
        });
        return recordEvent(tx, {
          number: row.number,
          revision: row.revision,
          type: "created",
          actor: actorKey,
        });
      },
    );
  }

  claim(
    actor: Principal,
    input: z.output<typeof ClaimSchema>,
  ): Promise<WriteReceipt> {
    return writeCase(
      this.db,
      { actor, type: "claimed", input },
      async (tx, row) => {
        if (row.state === "resolved") {
          throw new SupportStoreError(
            "CONFLICT",
            "Reopen the case before claiming it",
          );
        }
        if (
          actor.role === "agent" &&
          row.owner !== null &&
          row.owner !== actor.id
        ) {
          throw new SupportStoreError(
            "CONFLICT",
            "Another actor already owns this case",
          );
        }
        await tx.supportCase.update({
          where: { number: row.number },
          data: { owner: actor.id },
        });
      },
    );
  }

  async triage(
    actor: Principal,
    input: z.output<typeof TriageSchema>,
  ): Promise<WriteReceipt> {
    if (input.state !== undefined || input.dueAt !== undefined)
      requireOperator(actor);
    return writeCase(
      this.db,
      { actor, type: "triaged", input },
      async (tx, row) => {
        await tx.supportCase.update({
          where: { number: row.number },
          data: {
            ...(input.state === undefined ? {} : { state: input.state }),
            ...(input.priority === undefined
              ? {}
              : { priority: input.priority }),
            ...(input.kind === undefined ? {} : { kind: input.kind }),
            ...(input.dueAt === undefined ? {} : { dueAt: input.dueAt }),
          },
        });
      },
    );
  }

  note(
    actor: Principal,
    input: z.output<typeof NoteSchema>,
  ): Promise<WriteReceipt> {
    return writeCase(
      this.db,
      { actor, type: "noted", input },
      async (tx, row, sequence) => {
        await tx.supportMessage.create({
          data: {
            sequence,
            caseNumber: row.number,
            kind: "note",
            author: actor.id,
            body: input.body,
          },
        });
      },
    );
  }

  draft(
    actor: Principal,
    input: z.output<typeof DraftSchema>,
  ): Promise<WriteReceipt> {
    return writeCase(
      this.db,
      { actor, type: "drafted", input },
      async (tx, row) => {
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
          input.topic === undefined &&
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
          body: input.body,
          author: actor.id,
          topic: input.topic ?? null,
          evidence: input.evidence,
          basedOnInboundRevision: row.lastInboundRevision,
        };
        await tx.supportDraft.upsert({
          where: { caseNumber: row.number },
          update: draft,
          create: { caseNumber: row.number, ...draft },
        });
      },
    );
  }

  async discardDraft(
    actor: Principal,
    input: z.output<typeof DiscardDraftSchema>,
  ): Promise<WriteReceipt> {
    requireOperator(actor);
    return writeCase(
      this.db,
      { actor, type: "draft-discarded", input },
      async (tx, row) => {
        await tx.supportDraft.deleteMany({ where: { caseNumber: row.number } });
      },
    );
  }

  suggestLink(
    actor: Principal,
    input: z.output<typeof SuggestLinkSchema>,
  ): Promise<WriteReceipt> {
    return writeCase(
      this.db,
      { actor, type: "link-suggested", input },
      async (tx, row) => {
        await tx.supportCase.update({
          where: { number: row.number },
          data: { suggestedTrackerId: input.trackerId },
        });
      },
    );
  }

  async link(
    actor: Principal,
    input: z.output<typeof LinkSchema>,
  ): Promise<WriteReceipt> {
    requireOperator(actor);
    return writeCase(
      this.db,
      { actor, type: "linked", input },
      async (tx, row) => {
        await tx.supportCase.update({
          where: { number: row.number },
          data: { trackerId: input.trackerId, suggestedTrackerId: null },
        });
      },
    );
  }

  async approve(
    actor: Principal,
    input: z.output<typeof ApproveSchema>,
  ): Promise<WriteReceipt> {
    requireOperator(actor);
    return writeCase(
      this.db,
      { actor, type: "approved", input },
      async (tx, row, sequence) => {
        if (row.requesterId === null || row.channel === "manual") {
          throw new SupportStoreError(
            "CONFLICT",
            "This case has no verified reply destination",
          );
        }
        const historical = await tx.scoutLegacyHistory.findUnique({
          where: { caseNumber: row.number },
          select: { muted: true },
        });
        if (historical !== null) {
          throw new SupportStoreError(
            "CONFLICT",
            "Send replies to this historical conversation through Scout",
          );
        }
        if (row.state === "resolved") {
          throw new SupportStoreError(
            "CONFLICT",
            "Reopen the case before approving a reply",
          );
        }
        const [draft, pending] = await Promise.all([
          tx.supportDraft.findUnique({ where: { caseNumber: row.number } }),
          tx.supportDelivery.count({
            where: {
              caseNumber: row.number,
              state: { in: ["pending", "sending"] },
            },
          }),
        ]);
        if (
          draft !== null &&
          draft.basedOnInboundRevision < row.lastInboundRevision
        ) {
          throw new SupportStoreError(
            "CONFLICT",
            "A newer message arrived. Update or discard the draft and review again",
          );
        }
        if (pending !== 0)
          throw new SupportStoreError(
            "CONFLICT",
            "A reply is still being delivered",
          );
        await tx.supportMessage.create({
          data: {
            caseNumber: row.number,
            sequence,
            kind: "reply",
            body: input.body,
            author: actor.id,
            delivery: {
              create: {
                caseNumber: row.number,
                product: row.product,
                environment: row.environment,
                channel: row.channel,
                conversationId: row.conversationId,
                requesterId: row.requesterId,
                state:
                  row.channel === "scout-discord" ||
                  row.channel === "github-issue"
                    ? "pending"
                    : "delivered",
              },
            },
          },
        });
        await tx.supportDraft.deleteMany({ where: { caseNumber: row.number } });
        await tx.supportCase.update({
          where: { number: row.number },
          data: {
            state: "waiting-on-customer",
            dueAt: null,
            deliveryProblem: false,
          },
        });
      },
    );
  }

  async deleteCase(
    actor: Principal,
    input: z.output<typeof WriteCaseSchema>,
  ): Promise<WriteReceipt> {
    requireOperator(actor);
    const number = caseNumber(input.id);
    return this.db.$transaction(async (tx) => {
      const locked = await tx.supportCase.updateMany({
        where: { number, revision: input.expectedRevision },
        data: { revision: { increment: 1 } },
      });
      if (locked.count === 0) {
        const existing = await tx.supportCase.count({ where: { number } });
        if (existing === 0)
          return { id: input.id, revision: input.expectedRevision + 1 };
        throw new SupportStoreError(
          "CONFLICT",
          "The case changed. Refresh before deleting",
        );
      }
      if (
        (await tx.supportDelivery.count({
          where: { caseNumber: number, state: "sending" },
        })) !== 0
      ) {
        throw new SupportStoreError(
          "CONFLICT",
          "A reply is being delivered. Wait for its delivery outcome",
        );
      }
      await tx.supportSourceEvent.updateMany({
        where: { caseNumber: number },
        data: { signature: null },
      });
      await tx.supportCase.delete({ where: { number } });
      return { id: input.id, revision: input.expectedRevision + 1 };
    });
  }
}
