import { FileGuardError, type Transaction } from "#automation/files/types.ts";
import { lockRuntimeAuthority } from "#infrastructure/runtime/authority.ts";
import {
  assertPublicationActive,
  type PublicationContext,
} from "./invocation.ts";

/** Verify runtime is active at the expected epoch under the runtime SHARE lock. */
export async function publicationAuthorityGuard(
  tx: Transaction,
  context: PublicationContext,
  input: { libraryKind: "movies" | "tv"; recoveryEpoch: number },
): Promise<() => void> {
  assertPublicationActive(context);
  if (!(await lockRuntimeAuthority(tx, input.recoveryEpoch)))
    throw new FileGuardError("publication_runtime_inactive");
  return () => {
    assertPublicationActive(context);
  };
}
