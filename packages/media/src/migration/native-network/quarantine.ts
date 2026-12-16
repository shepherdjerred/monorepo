import type { PlexClient } from "#integrations/plex.ts";
import {
  NativeQuarantineScopeSchema,
  NativeQuarantineNetworkEvidenceSchema,
} from "#shared/native-recovery/quarantine.ts";
import {
  assertNativeQuarantineSnapshot,
  lockNativeQuarantineScope,
} from "#infrastructure/native-quarantine/guards.ts";
import {
  createNativeNetworkObserver,
  type NativeRecoveryObserverContext,
} from "./producer.ts";
import { observeQuarantinePlex } from "./quarantine-plex.ts";

export type NativeQuarantineObserverContext = Omit<
  NativeRecoveryObserverContext,
  "plex"
> & {
  plex: NativeRecoveryObserverContext["plex"] &
    Pick<PlexClient, "activeSessions">;
};

export function createNativeQuarantineObserver(
  context: NativeQuarantineObserverContext,
) {
  return createNativeNetworkObserver(context, {
    parseScope: (raw) => NativeQuarantineScopeSchema.parse(raw),
    assertSnapshot: assertNativeQuarantineSnapshot,
    lockScope: lockNativeQuarantineScope,
    observePlex: observeQuarantinePlex,
    parseEvidence: (input) =>
      NativeQuarantineNetworkEvidenceSchema.parse({
        schemaVersion: 2,
        lifecycleKind: "committed_quarantine",
        ...input,
      }),
    inapplicableMessage:
      "Native quarantine observation is no longer applicable",
  });
}
