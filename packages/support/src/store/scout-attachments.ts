import type { Prisma, PrismaClient } from "#prisma/client.ts";
import { caseNumber } from "@shepherdjerred/ops-model/support/contract.ts";
import {
  MAX_SCOUT_SCREENSHOTS,
  type ScoutAttachmentDownloadSchema,
  type ScoutAttachmentDraftSchema,
  type ScoutAttachmentOwnerSchema,
  type ScoutAttachmentRefSchema,
  type ScoutAttachmentReserveSchema,
  type ScoutAttachmentStoredSchema,
  type ScoutDiscordAttachmentSchema,
} from "@shepherdjerred/ops-model/support/scout-attachments.ts";
import type { z } from "zod";
import { SupportStoreError } from "./primitives.ts";
import {
  consumeScoutUploadBudget,
  lockScoutSenderPolicy,
} from "./scout-sender-policy.ts";

type Owner = z.output<typeof ScoutAttachmentOwnerSchema>;
type Draft = z.output<typeof ScoutAttachmentDraftSchema>;
type FileRef = z.output<typeof ScoutAttachmentRefSchema>;
type Reserve = z.output<typeof ScoutAttachmentReserveSchema>;
type Stored = z.output<typeof ScoutAttachmentStoredSchema>;
export type ScoutIntakeAttachments = {
  web: readonly string[];
  discord: readonly z.output<typeof ScoutDiscordAttachmentSchema>[];
};

const draftLifetimeMs = 24 * 60 * 60_000;
const fileMetadata = {
  id: true,
  name: true,
  size: true,
  state: true,
  contentType: true,
} as const;
const privateMetadata = {
  ...fileMetadata,
  objectKey: true,
  digest: true,
} as const;

function newObjectKey() {
  return `support-central/${crypto.randomUUID()}`;
}

function refWhere({ environment, id }: FileRef) {
  return { environment_id: { environment, id } };
}

export async function scoutDrafts(db: PrismaClient, owner: Owner) {
  const drafts = await db.scoutAttachment.findMany({
    where: { ...owner, messageId: null, expiresAt: { gt: new Date() } },
    orderBy: { expiresAt: "asc" },
    select: fileMetadata,
  });
  return drafts.map((draft) => ({ ...draft, size: Number(draft.size) }));
}

export async function reserveScoutDraft(db: PrismaClient, input: Reserve) {
  return await db.$transaction(async (tx) => {
    const where = await lockScoutSenderPolicy(tx, input);
    const policy = await tx.scoutSenderPolicy.findUniqueOrThrow({ where });
    if (policy.muted)
      throw new SupportStoreError("FORBIDDEN", "This conversation is muted");
    const { environment, requesterId, id, size, name, contentType, digest } =
      input;
    const now = new Date();
    const existing = await tx.scoutAttachment.findUnique({
      where: refWhere(input),
    });
    if (existing !== null) {
      if (
        existing.requesterId !== requesterId ||
        existing.name !== name ||
        existing.size !== BigInt(size) ||
        existing.contentType !== contentType ||
        existing.digest !== digest ||
        (existing.expiresAt !== null && existing.expiresAt <= now)
      )
        throw new SupportStoreError(
          "CONFLICT",
          "That screenshot request was already used",
        );
      return {
        id,
        objectKey: existing.objectKey,
        stored: existing.state === "STORED",
      };
    }
    if (
      (await tx.scoutDeletedAttachment.findUnique({
        where: refWhere(input),
      })) !== null
    )
      throw new SupportStoreError(
        "CONFLICT",
        "That screenshot was removed. Choose the screenshot again",
      );
    const drafts = await tx.scoutAttachment.count({
      where: {
        environment,
        requesterId,
        messageId: null,
        expiresAt: { gt: now },
      },
    });
    if (drafts >= MAX_SCOUT_SCREENSHOTS)
      throw new SupportStoreError(
        "TOO_MANY_REQUESTS",
        "Attach or remove your existing screenshots before uploading more",
      );
    await consumeScoutUploadBudget(tx, input, 1, now);
    const objectKey = newObjectKey();
    await tx.scoutAttachment.create({
      data: {
        environment,
        requesterId,
        id,
        size,
        name,
        contentType,
        digest,
        objectKey,
        state: "PENDING",
        expiresAt: new Date(now.getTime() + draftLifetimeMs),
      },
    });
    return { id, objectKey, stored: false };
  });
}

export async function completeScoutDraft(db: PrismaClient, input: Stored) {
  const updated = await db.scoutAttachment.updateMany({
    where: { ...input, expiresAt: { gt: new Date() }, messageId: null },
    data: { state: "STORED" },
  });
  if (updated.count === 0)
    throw new SupportStoreError(
      "NOT_FOUND",
      "Screenshot draft is no longer available",
    );
  return { id: input.id };
}

export async function removeScoutDraft(db: PrismaClient, input: Draft) {
  return await db.$transaction(async (tx) => {
    await lockScoutSenderPolicy(tx, input);
    const file = await tx.scoutAttachment.findUnique({
      where: refWhere(input),
    });
    if (file === null) return { removed: true, saved: false };
    if (file.requesterId !== input.requesterId)
      throw new SupportStoreError(
        "NOT_FOUND",
        "Unsubmitted screenshot not found",
      );
    if (file.messageId !== null) return { removed: false, saved: true };
    await tx.scoutAttachment.delete({ where: refWhere(input) });
    return { removed: true, saved: false };
  });
}

export async function findScoutDownload(
  db: PrismaClient,
  {
    environment,
    requesterId,
    id,
    operator,
    caseId,
  }: z.input<typeof ScoutAttachmentDownloadSchema>,
) {
  const owner = operator === true ? {} : { requesterId };
  const file = await db.scoutAttachment.findFirst({
    where: {
      environment,
      id,
      ...owner,
      state: "STORED",
      OR: [
        ...(caseId === undefined
          ? [{ expiresAt: { gt: new Date() }, messageId: null }]
          : []),
        {
          message: {
            supportCase: {
              product: "scout",
              environment,
              ...owner,
              ...(caseId === undefined ? {} : { number: caseNumber(caseId) }),
            },
          },
        },
      ],
    },
    select: privateMetadata,
  });
  if (file === null)
    throw new SupportStoreError("NOT_FOUND", "Screenshot not found");
  return { ...file, size: Number(file.size) };
}

export async function attachScoutFiles(
  tx: Prisma.TransactionClient,
  owner: Owner,
  messageId: string,
  attachments: ScoutIntakeAttachments,
) {
  const now = new Date();
  const updated = await tx.scoutAttachment.updateMany({
    where: {
      ...owner,
      id: { in: [...attachments.web] },
      state: "STORED",
      messageId: null,
      expiresAt: { gt: now },
    },
    data: { messageId, expiresAt: null },
  });
  if (updated.count !== attachments.web.length)
    throw new SupportStoreError(
      "BAD_REQUEST",
      "A screenshot draft is no longer available",
    );
  if (attachments.discord.length === 0) return;
  await consumeScoutUploadBudget(tx, owner, attachments.discord.length, now);
  const pending = attachments.discord.map(
    ({ url, id: _discordId, ...file }) => ({
      ...file,
      ...owner,
      id: crypto.randomUUID(),
      objectKey: newObjectKey(),
      messageId,
      state: "PENDING",
      url,
    }),
  );
  await tx.scoutAttachment.createMany({
    data: pending.map(({ url: _url, ...file }) => file),
  });
  await tx.scoutAttachmentJob.createMany({
    data: pending.map(({ environment, objectKey, requesterId, id, url }) => ({
      environment,
      objectKey,
      requesterId,
      attachmentId: id,
      sourceUrl: url,
      kind: "archive",
    })),
  });
}
