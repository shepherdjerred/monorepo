import type { z } from "zod";
import type { Database } from "#infrastructure/database.ts";
import type { MediaActor } from "#application/auth.ts";
import { requireOwner } from "#application/errors.ts";
import { MediaCommandBase } from "#infrastructure/command-base.ts";
import {
  PrepareNativeQuarantineSchema,
  NativeQuarantineScopeSchema,
} from "#shared/native-recovery/quarantine.ts";
import { ApplyNativeRecoverySchema } from "#shared/native-recovery.ts";
import {
  prepareNativeRecoveryPlan,
  applyNativeRecoveryPlan,
} from "#infrastructure/native-recovery/plan-commands.ts";
import { buildNativeQuarantineScope } from "./scope.ts";
import {
  lockNativeQuarantineScope,
  assertNativeQuarantineSnapshot,
} from "./guards.ts";

export class PrismaNativeQuarantine extends MediaCommandBase {
  constructor(db: Database) {
    super(db, { keepDays: 30 });
  }
  async prepare(
    actor: MediaActor,
    key: string,
    raw: z.input<typeof PrepareNativeQuarantineSchema>,
  ) {
    requireOwner(actor);
    const input = PrepareNativeQuarantineSchema.parse(raw);
    return this.command(
      actor,
      key,
      { kind: "prepare_native_quarantine", input },
      (tx) =>
        prepareNativeRecoveryPlan(tx, {
          actor,
          input,
          buildScope: buildNativeQuarantineScope,
          lockScope: lockNativeQuarantineScope,
          operationKeyPrefix: "native-quarantine-prepare",
          operationKind: "prepare_native_quarantine",
          runtimeChangedMessage:
            "Inspect the current restore state before preparing quarantine recovery",
          scopeChangedMessage:
            "Quarantine coverage changed; select the exact complete group again",
        }),
    );
  }
  async apply(
    actor: MediaActor,
    key: string,
    id: string,
    raw: z.input<typeof ApplyNativeRecoverySchema>,
  ) {
    requireOwner(actor);
    const input = ApplyNativeRecoverySchema.parse(raw);
    return this.command(
      actor,
      key,
      { kind: "apply_native_quarantine", input: { id, ...input } },
      (tx) =>
        applyNativeRecoveryPlan(tx, {
          actor,
          id,
          input,
          scopeSchema: NativeQuarantineScopeSchema,
          lockScope: lockNativeQuarantineScope,
          assertSnapshot: assertNativeQuarantineSnapshot,
          operationKeyPrefix: "native-quarantine-apply",
          operationKind: "apply_native_quarantine",
          reviewChangedMessage:
            "Inspect and approve a fresh exact quarantine recovery plan",
        }),
    );
  }
}
