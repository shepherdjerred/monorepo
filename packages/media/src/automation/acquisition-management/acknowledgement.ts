import type { AcquisitionAttempt } from "#generated/prisma/client.ts";
import type { MediaAutomationContext } from "#automation/context.ts";
import { managedSeriesIdentity } from "#shared/acquisition/library-management.ts";
import { findPlexBindingsForMediaIds } from "#infrastructure/plex-binding/store.ts";

/** A completed transfer retry acknowledges its bound media items; it cannot project downloading again. */
export async function acknowledgeManagedAcquisition(
  context: MediaAutomationContext,
  _input: { operationId: string; attemptId: string },
  attempt: AcquisitionAttempt,
) {
  if (
    managedSeriesIdentity(attempt.identityEvidence) === null ||
    attempt.state !== "completed"
  )
    return false;
  const invocation = context.libraryManagement;
  if (invocation === undefined)
    throw new Error("Managed acknowledgement requires its original invocation");
  context.plexBindingExecution().signal.throwIfAborted();
  const bindings = await findPlexBindingsForMediaIds(
    context.db,
    attempt.mediaIds,
    invocation.access.serverMachineId,
  );
  context.plexBindingExecution().signal.throwIfAborted();
  if (bindings.length !== attempt.mediaIds.length)
    throw new Error("Completed managed acquisition is missing Plex bindings");
  return true;
}
