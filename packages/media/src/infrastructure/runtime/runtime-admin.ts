import type { z } from "zod";
import type { Prisma } from "#generated/prisma/client.ts";
import type { MediaActor } from "#application/auth.ts";
import { MediaError, requireOwner } from "#application/errors.ts";
import {
  RuntimeStateSchema,
  SetRuntimeSchema,
} from "#shared/runtime/contract.ts";
import { PrismaMediaCommands } from "#infrastructure/commands.ts";
import type { Database } from "#infrastructure/database.ts";

/** Caller owns the authenticated idempotent command transaction. */
export async function setRuntimeMode(
  tx: Prisma.TransactionClient,
  input: z.infer<typeof SetRuntimeSchema>,
  actorId: string,
) {
  await tx.$queryRaw`SELECT id FROM "MediaRuntimeState" WHERE id = 'singleton' FOR UPDATE`;
  const current = await tx.mediaRuntimeState.findUniqueOrThrow({
    where: { id: "singleton" },
  });
  if (current.version !== input.expectedVersion)
    throw new MediaError(
      "runtime_changed",
      "Refresh the runtime before changing it",
      409,
    );
  await tx.$queryRaw`SELECT id FROM "MediaUser" WHERE id = ${actorId} FOR SHARE`;
  const owner = await tx.mediaUser.findUnique({
    where: { id: actorId },
    select: { role: true, restricted: true },
  });
  if (owner?.role !== "owner" || owner.restricted)
    throw new MediaError(
      "owner_required",
      "An unrestricted Media owner is required to change the runtime",
      403,
    );
  return tx.mediaRuntimeState.update({
    where: { id: "singleton" },
    data: {
      mode: input.mode,
      reason: input.reason ?? null,
      version: { increment: 1 },
    },
  });
}

export class PrismaRuntimeAdministration extends PrismaMediaCommands {
  constructor(private readonly runtimeDatabase: Database) {
    super(runtimeDatabase, { keepDays: 30 });
  }

  async runtime(actor: MediaActor) {
    requireOwner(actor);
    const row = await this.runtimeDatabase.mediaRuntimeState.findUniqueOrThrow({
      where: { id: "singleton" },
    });
    return runtimeView(row);
  }

  setRuntime(
    actor: MediaActor,
    key: string,
    raw: z.input<typeof SetRuntimeSchema>,
    operatorSubject?: string,
  ) {
    requireOwner(actor);
    const input = SetRuntimeSchema.parse(raw);
    return this.commandWithProtocol(
      actor,
      key,
      {
        command: {
          kind: "set_runtime",
          input,
          ...(operatorSubject === undefined ? {} : { operatorSubject }),
        },
        decode: (value) => RuntimeStateSchema.parse(value),
      },
      async (tx) => {
        const row = await setRuntimeMode(tx, input, actor.id);
        const result = runtimeView(row);
        if (operatorSubject !== undefined)
          await tx.applicationEvent.create({
            data: {
              actorId: operatorSubject,
              kind: "operator_runtime_changed",
              payload: { delegatedOwnerId: actor.id, ...result },
            },
          });
        return result;
      },
    );
  }
}

function runtimeView(row: Awaited<ReturnType<typeof setRuntimeMode>>) {
  const { mode, reason, recoveryEpoch, version, updatedAt } = row;
  return RuntimeStateSchema.parse({
    mode,
    reason,
    recoveryEpoch,
    version,
    updatedAt: updatedAt.toISOString(),
  });
}
