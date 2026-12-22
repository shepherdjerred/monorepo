import type { PublicationContext } from "#automation/publication-proof/invocation.ts";
import {
  managedSeriesIdentity,
  seriesPackIdentityV1,
} from "#shared/acquisition/library-management.ts";

/** The Files root retains its original execution; repeated authorization shares one traversal allowance. */
export async function libraryFileInvocation(
  context: PublicationContext,
  rawIdentity: unknown,
) {
  if (
    managedSeriesIdentity(rawIdentity) === null &&
    seriesPackIdentityV1(rawIdentity) === null
  )
    return context;
  context.execution.signal.throwIfAborted();
  const access = await context.plexAccess("show");
  context.execution.signal.throwIfAborted();
  return {
    ...context,
    libraryManagement: { access },
  };
}
