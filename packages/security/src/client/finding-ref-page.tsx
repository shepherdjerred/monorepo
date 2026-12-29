/**
 * Project-agnostic finding resolver page (`/security/findings/$ref`).
 * Resolves `SEC-N` (or finding UUID) without requiring `$project` in the URL
 * and replaces the route with `/security/$project/findings/SEC-N`.
 */
import { BackLink, HeaderBar, State } from "@shepherdjerred/console-ui";
import { routerHrefLink, RouterLink } from "@shepherdjerred/console-client";
import { Loaded, type QueryOutcome } from "@shepherdjerred/loaded/index.ts";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { Navigate } from "@tanstack/react-router";
import { GetFindingInputSchema } from "#shared/contract.ts";
import {
  ResolveFindingRefResultSchema,
  type ResolveFindingRefResult,
} from "#shared/finding-ref.ts";
import { securityKeys } from "#client/api.ts";
import { requestTrpc, SecurityApiError } from "#client/api-wire.ts";
import { allFindingsPath, findingDetailPath } from "#client/paths.ts";
import { SecurityLoadError } from "#client/ui.tsx";

function resolveFindingRefQuery(ref: string) {
  return queryOptions({
    queryKey: [...securityKeys.all, "finding-ref", ref] as const,
    queryFn: async ({
      signal,
    }): Promise<QueryOutcome<ResolveFindingRefResult>> => {
      try {
        const value = await requestTrpc({
          method: "GET",
          procedure: "resolveFindingRef",
          payload: GetFindingInputSchema.parse({ ref }),
          output: ResolveFindingRefResultSchema,
          signal,
        });
        return { kind: "data", value };
      } catch (error) {
        if (
          error instanceof SecurityApiError &&
          error.code === "UNAUTHORIZED"
        ) {
          return { kind: "unavailable", error };
        }
        throw error;
      }
    },
  });
}

export function FindingRefPage({
  findingRef,
}: {
  readonly findingRef: string;
}): React.JSX.Element {
  const query = useQuery(resolveFindingRefQuery(findingRef));
  const resolved = Loaded.fromQueryOutcome(query);

  return (
    <main>
      <title>{`${findingRef} · Findings · Security · Hub`}</title>
      <HeaderBar
        titleId="main-heading"
        lead={
          <BackLink
            href={allFindingsPath()}
            label="Findings"
            renderLink={routerHrefLink}
          />
        }
        title={findingRef}
      />
      <LoadingBlock
        values={{ resolved }}
        fallback={<State kind="loading">Resolving finding…</State>}
        renderError={(errors) => (
          <SecurityLoadError
            message={`Finding unavailable: ${Loaded.messageOf(errors[0].error)}`}
            fetching={resolved.fetching}
            retry={() => {
              void query.refetch();
            }}
          />
        )}
      >
        {({ resolved: match }) => {
          const href = findingDetailPath(match.projectSlug, match.identifier);
          return (
            <>
              <Navigate to={href} replace />
              <State
                kind="loading"
                action={
                  <RouterLink href={href}>Open {match.identifier}</RouterLink>
                }
              >
                Opening {match.identifier} in {match.projectSlug}…
              </State>
            </>
          );
        }}
      </LoadingBlock>
    </main>
  );
}
