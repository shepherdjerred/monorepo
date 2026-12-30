import { createTRPCClient, routerType, httpLink } from "@trpc/client";
import type { AppRouter } from "@shepherdjerred/tracker/contract";
import type { FetchLike } from "#infrastructure/fetch.ts";
import type { CreateTrackerIssueInput } from "#shared/contract.ts";

const REQUEST_TIMEOUT_MS = 20_000;

export type CreateTrackerIssueRequest = {
  readonly title: string;
  readonly description: string;
  readonly urgency: CreateTrackerIssueInput["urgency"];
  readonly impact: CreateTrackerIssueInput["impact"];
  readonly effort: CreateTrackerIssueInput["effort"];
};

export type CreatedTrackerIssueLink = {
  readonly identifier: string;
  readonly url: string;
};

export type TrackerIssueClient = {
  readonly createIssue: (
    request: CreateTrackerIssueRequest,
  ) => Promise<CreatedTrackerIssueLink>;
  readonly issueUrlForIdentifier: (identifier: string) => string;
};

export function createTrackerIssueClient(options: {
  readonly apiUrl: string;
  readonly publicUrl: string;
  readonly fetchFn?: FetchLike | undefined;
}): TrackerIssueClient {
  const apiBase = new URL(options.apiUrl).toString().replace(/\/+$/u, "");
  const publicBase = new URL(options.publicUrl).toString().replace(/\/+$/u, "");
  const fetchFn = options.fetchFn ?? globalThis.fetch;

  const trpc = createTRPCClient({
    router: routerType<AppRouter>(),
    links: [
      httpLink({
        url: `${apiBase}/trpc`,
        fetch: async (input, init) => {
          const target = input instanceof Request ? input.url : input;
          const timeoutSignal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
          const signal =
            init?.signal === undefined || init.signal === null
              ? timeoutSignal
              : AbortSignal.any([init.signal, timeoutSignal]);
          const response = await fetchFn(target, { ...init, signal });
          return {
            status: response.status,
            ok: response.ok,
            headers: response.headers,
            json: (): Promise<unknown> => response.json(),
            text: () => response.text(),
            body: null,
          };
        },
      }),
    ],
  });

  const issueUrlForIdentifier = (identifier: string): string =>
    `${publicBase}/issues/${encodeURIComponent(identifier)}`;

  return {
    issueUrlForIdentifier,
    createIssue: async (request) => {
      const created = await trpc.issues.create.mutate({
        actor: {
          kind: "runner",
          key: "service:errors",
          name: "Errors",
          metadata: {},
        },
        teamKey: "AI",
        title: request.title,
        description: request.description,
        urgency: request.urgency,
        impact: request.impact,
        effort: request.effort,
        labels: ["Bug"],
      });
      return {
        identifier: created.identifier,
        url: issueUrlForIdentifier(created.identifier),
      };
    },
  };
}
