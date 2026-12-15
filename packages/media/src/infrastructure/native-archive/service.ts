import type { z } from "zod";
import type { Database } from "#infrastructure/database.ts";
import type { MediaActor } from "#application/auth.ts";
import { requireOwner } from "#application/errors.ts";
import { MediaCommandBase } from "#infrastructure/command-base.ts";
import {
  PrepareNativeArchiveSchema,
  NativeArchiveScopeSchema,
} from "#shared/native-recovery/archive.ts";
import { ApplyNativeRecoverySchema } from "#shared/native-recovery.ts";
import {
  prepareNativeRecoveryPlan,
  applyNativeRecoveryPlan,
} from "#infrastructure/native-recovery/plan-commands.ts";
import { buildNativeArchiveScope } from "./scope.ts";
import {
  lockNativeArchiveScope,
  assertNativeArchiveSnapshot,
} from "./guards.ts";

export class PrismaNativeArchive extends MediaCommandBase {
  constructor(db: Database) {
    super(db, { keepDays: 30 });
  }
  async prepare(
    actor: MediaActor,
    key: string,
    raw: z.input<typeof PrepareNativeArchiveSchema>,
  ) {
    requireOwner(actor);
    const input = PrepareNativeArchiveSchema.parse(raw);
    return this.command(
      actor,
      key,
      { kind: "prepare_native_archive", input },
      (tx) =>
        prepareNativeRecoveryPlan(tx, {
          actor,
          input,
          buildScope: buildNativeArchiveScope,
          lockScope: lockNativeArchiveScope,
          operationKeyPrefix: "native-archive-prepare",
          operationKind: "prepare_native_archive",
          runtimeChangedMessage:
            "Inspect the current restore state before preparing archive recovery",
          scopeChangedMessage:
            "Archive closure changed; review the complete physical selection again",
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
      { kind: "apply_native_archive", input: { id, ...input } },
      (tx) =>
        applyNativeRecoveryPlan(tx, {
          actor,
          id,
          input,
          scopeSchema: NativeArchiveScopeSchema,
          lockScope: lockNativeArchiveScope,
          assertSnapshot: assertNativeArchiveSnapshot,
          operationKeyPrefix: "native-archive-apply",
          operationKind: "apply_native_archive",
          reviewChangedMessage:
            "Inspect and approve a fresh exact archive recovery plan",
        }),
    );
  }
}
