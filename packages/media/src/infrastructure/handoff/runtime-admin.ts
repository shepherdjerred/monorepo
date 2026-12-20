import type { z } from "zod";
import type { MediaActor } from "#application/auth.ts";
import { requireOwner } from "#application/errors.ts";
import {
  RuntimeStateSchema,
  SetRuntimeSchema,
} from "#shared/runtime/contract.ts";
import { PrismaMediaCommands } from "#infrastructure/commands.ts";
import type { Database } from "#infrastructure/database.ts";
import { setManagedRuntime } from "./parallel-runtime.ts";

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
        const row = await setManagedRuntime(tx, input, actor.id);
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

function runtimeView(row: Awaited<ReturnType<typeof setManagedRuntime>>) {
  const { mode, recoveryEpoch, ownershipConfirmed, version } = row;
  return RuntimeStateSchema.parse({
    mode,
    recoveryEpoch,
    ownershipConfirmed,
    version,
  });
}
