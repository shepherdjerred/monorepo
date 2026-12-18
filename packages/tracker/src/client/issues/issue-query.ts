import { skipToken, useQuery } from "@tanstack/react-query";
import { useTRPC } from "#client/data/api.ts";
import { useCurrentActor } from "#client/data/identity.ts";

/** One issue with its comments, relations and attachments. */
export function useIssue(identifier: string | undefined) {
  const trpc = useTRPC();
  const actor = useCurrentActor();
  return useQuery(
    trpc.issues.byIdentifier.queryOptions(
      identifier === undefined
        ? skipToken
        : { identifier, viewerActorKey: actor.key },
    ),
  );
}
