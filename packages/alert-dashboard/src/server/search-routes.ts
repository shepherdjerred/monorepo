import { Temporal } from "@js-temporal/polyfill";
import {
  HubFederatedSearchResponseSchema,
  HubRailStatusResponseSchema,
  type HubFederatedSearchItem,
  type HubFederatedSearchResponse,
} from "@shepherdjerred/console-client/hub-search";

type HubRailStatusResponse = z.infer<typeof HubRailStatusResponseSchema>;
import { tailnetReadOnlyCors } from "@shepherdjerred/console-server";
import { ServiceIndex } from "@shepherdjerred/ops-model/catalog.ts";
import type {
  FlagsFacet,
  GolinkFacet,
} from "@shepherdjerred/ops-model/facets.ts";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import type { Env, Hono } from "hono";
import { z } from "zod";

import type { AlertService } from "#application/alert-service";
import { readHiddenConsoles } from "./hidden-consoles.ts";
import {
  deriveRailStatusFromOps,
  type RailStatusSnapshot,
} from "./rail-status.ts";
import {
  formatLocalAlertItems,
  rankSearchResults,
  runSource,
  searchCatalogServices,
  searchOpsFlags,
  searchOpsGolinks,
} from "./search/ranking.ts";
import {
  searchInternalMerge,
  searchInternalSecurity,
} from "./search/hub-sources.ts";
import {
  PER_SOURCE_LIMIT,
  searchAgentsSource,
  searchDeliverySource,
  searchErrorsSource,
  searchExperimentsSource,
  searchInternalIncidents,
  searchTrackerSource,
  type FetchLike,
  type InternalRequestFn,
} from "./search-sources.ts";

export const SEARCH_SCOPES = [
  "all",
  "services",
  "tracker",
  "incidents",
  "security",
  "experiments",
  "merge",
  "flags",
  "golink",
  "errors",
  "deployments",
  "alerts",
  "agents",
] as const;

export type SearchScope = (typeof SEARCH_SCOPES)[number];

export const SearchQuerySchema = z.object({
  q: z.string().trim().max(200).default(""),
  scope: z.enum(SEARCH_SCOPES).default("all"),
});
export type SearchQueryInput = z.input<typeof SearchQuerySchema>;

const SOURCE_TIMEOUT_MS = 1200;

export type FederatedSearchUpstreams = {
  readonly trackerInternalUrl?: string | undefined;
  readonly errorsInternalUrl?: string | undefined;
  readonly errorsReadToken?: string | undefined;
  readonly deliveryInternalUrl?: string | undefined;
  readonly deliveryReadToken?: string | undefined;
  readonly agentsInternalUrl?: string | undefined;
  readonly agentsHubToken?: string | undefined;
  readonly experimentsInternalUrl?: string | undefined;
  readonly experimentsHubToken?: string | undefined;
  readonly mergeInternalToken?: string | undefined;
  readonly fetch?: FetchLike | undefined;
  readonly sourceTimeoutMs?: number | undefined;
};

export type SearchAlertPort = Pick<AlertService, "listAlerts" | "openCounts">;
export type SearchOpsFacetsSnapshot = {
  readonly facets: {
    readonly flags?: FlagsFacet | undefined;
    readonly golink?: GolinkFacet | undefined;
  };
};
export type SearchOpsPort = {
  readonly freshSnapshot: (
    includeStale?: boolean,
  ) => Promise<RailStatusSnapshot>;
  readonly facets?: (() => Promise<SearchOpsFacetsSnapshot>) | undefined;
};

export type SearchOperatorVerifier = (
  request: Request,
) => Promise<
  | { readonly login: string; readonly displayName?: string | null }
  | { readonly status: 401 | 403 | 503; readonly error: string }
>;

export type SearchRoutesOptions = {
  readonly service: SearchAlertPort;
  readonly ops: SearchOpsPort;
  readonly services?: ServiceIndex | undefined;
  readonly upstreams?: FederatedSearchUpstreams | undefined;
  readonly internalRequest?: InternalRequestFn | undefined;
  readonly verifyOperator?: SearchOperatorVerifier | undefined;
  readonly now?: (() => string) | undefined;
  /** Operator consoles the switchers leave out; none without it. */
  readonly hiddenConsoles?: (() => Promise<readonly string[]>) | undefined;
};

export type SearchHandlers = {
  readonly search: (
    input: SearchQueryInput,
    rawRequest: Request,
    parentSignal: AbortSignal,
  ) => Promise<HubFederatedSearchResponse>;
  readonly railStatus: () => Promise<HubRailStatusResponse>;
};

function enqueueUpstreamSearches(params: {
  readonly scope: SearchScope;
  readonly query: string;
  readonly upstreams: FederatedSearchUpstreams;
  readonly fetchImpl: FetchLike;
  readonly verifyOperator: SearchOperatorVerifier | undefined;
  readonly rawRequest: Request;
  readonly add: (
    name: string,
    load: (signal: AbortSignal) => Promise<readonly HubFederatedSearchItem[]>,
  ) => void;
}): void {
  const include = (target: SearchScope): boolean =>
    params.scope === "all" || params.scope === target;
  const { upstreams, fetchImpl, query, add } = params;

  if (include("tracker") && upstreams.trackerInternalUrl !== undefined) {
    const baseUrl = upstreams.trackerInternalUrl;
    add("tracker", (signal) =>
      searchTrackerSource({ fetchImpl, baseUrl, query, signal }),
    );
  }
  if (include("errors") && upstreams.errorsInternalUrl !== undefined) {
    const baseUrl = upstreams.errorsInternalUrl;
    add("errors", (signal) =>
      searchErrorsSource({
        fetchImpl,
        baseUrl,
        query,
        signal,
        token: upstreams.errorsReadToken,
      }),
    );
  }
  if (include("deployments") && upstreams.deliveryInternalUrl !== undefined) {
    const baseUrl = upstreams.deliveryInternalUrl;
    add("deployments", (signal) =>
      searchDeliverySource({
        fetchImpl,
        baseUrl,
        query,
        signal,
        token: upstreams.deliveryReadToken,
      }),
    );
  }
  if (
    include("experiments") &&
    upstreams.experimentsInternalUrl !== undefined &&
    params.verifyOperator !== undefined
  ) {
    const baseUrl = upstreams.experimentsInternalUrl;
    const verifyOperator = params.verifyOperator;
    add("experiments", async (signal) => {
      const verified = await verifyOperator(params.rawRequest);
      if ("error" in verified) return [];
      return searchExperimentsSource({
        fetchImpl,
        baseUrl,
        query,
        signal,
        token: upstreams.experimentsHubToken,
        operatorLogin: verified.login,
      });
    });
  }
  if (include("agents") && upstreams.agentsInternalUrl !== undefined) {
    const baseUrl = upstreams.agentsInternalUrl;
    add("agents", (signal) =>
      searchAgentsSource({
        fetchImpl,
        baseUrl,
        query,
        signal,
        token: upstreams.agentsHubToken,
      }),
    );
  }
}

export function createSearchHandlers<E extends Env>(
  app: Hono<E>,
  options: SearchRoutesOptions,
): SearchHandlers {
  const services = options.services ?? new ServiceIndex();
  const upstreams = options.upstreams ?? {};
  const fetchImpl: FetchLike = upstreams.fetch ?? globalThis.fetch;
  const timeoutMs = upstreams.sourceTimeoutMs ?? SOURCE_TIMEOUT_MS;
  const now = options.now ?? (() => Temporal.Now.instant().toString());
  const internalRequest: InternalRequestFn =
    options.internalRequest ??
    ((
      path: string,
      signal: AbortSignal,
      headers?: Readonly<Record<string, string>>,
    ) =>
      Promise.resolve(
        app.request(
          new Request(new URL(path, "http://hub.internal").toString(), {
            method: "GET",
            headers: { accept: "application/json", ...headers },
            signal,
          }),
        ),
      ));

  return {
    async search(input, rawRequest, parentSignal) {
      const parsed = SearchQuerySchema.parse(input);
      if (parsed.q === "") {
        return HubFederatedSearchResponseSchema.parse({
          results: [],
          degradedSources: [],
        });
      }

      const scope = parsed.scope;
      const include = (target: SearchScope): boolean =>
        scope === "all" || scope === target;
      const degraded: string[] = [];
      const tasks: Promise<readonly HubFederatedSearchItem[]>[] = [];

      const add = (
        name: string,
        load: (
          signal: AbortSignal,
        ) => Promise<readonly HubFederatedSearchItem[]>,
      ): void => {
        tasks.push(
          runSource({ name, parentSignal, timeoutMs, degraded, load }),
        );
      };

      if (include("services")) {
        tasks.push(Promise.resolve(searchCatalogServices(services, parsed.q)));
      }

      if (include("incidents")) {
        add("incidents", (signal) =>
          searchInternalIncidents(internalRequest, parsed.q, signal),
        );
      }

      if (include("security")) {
        add("security", (signal) =>
          searchInternalSecurity(internalRequest, parsed.q, signal),
        );
      }

      if (include("merge") && upstreams.mergeInternalToken !== undefined) {
        const token = upstreams.mergeInternalToken;
        add("merge", (signal) =>
          searchInternalMerge(internalRequest, parsed.q, signal, token),
        );
      }

      const facetsReader = options.ops.facets;
      if (
        facetsReader !== undefined &&
        (include("flags") || include("golink"))
      ) {
        const sharedFacets = facetsReader();
        if (include("flags")) {
          add("flags", async () => {
            const { facets } = await sharedFacets;
            return facets.flags
              ? searchOpsFlags(facets.flags.flags, parsed.q)
              : [];
          });
        }
        if (include("golink")) {
          add("golink", async () => {
            const { facets } = await sharedFacets;
            return facets.golink
              ? searchOpsGolinks(facets.golink.links, parsed.q)
              : [];
          });
        }
      }

      enqueueUpstreamSearches({
        scope,
        query: parsed.q,
        upstreams,
        fetchImpl,
        verifyOperator: options.verifyOperator,
        rawRequest,
        add,
      });

      // Dispatch local SQLite alert search after async network/internal sources
      // are in flight so synchronous SQLite scans do not delay upstream socket
      // dispatch or starve sibling deadlines.
      if (include("alerts")) {
        const deferToNetworkDispatch =
          tasks.length > (include("services") ? 1 : 0);
        add("alerts", async () => {
          if (deferToNetworkDispatch) {
            await new Promise<void>((resolve) => {
              setTimeout(resolve, 0);
            });
          }
          const { items } = await options.service.listAlerts({
            search: parsed.q,
            scope: "all",
            limit: PER_SOURCE_LIMIT,
          });
          return formatLocalAlertItems(items);
        });
      }

      const settled = await Promise.all(tasks);
      return HubFederatedSearchResponseSchema.parse({
        results: rankSearchResults(settled.flat(), parsed.q),
        degradedSources: degraded,
      });
    },

    async railStatus() {
      const [summary, snapshot, hidden] = await Promise.all([
        options.service.openCounts(),
        options.ops.freshSnapshot(true),
        readHiddenConsoles(options.hiddenConsoles),
      ]);
      return HubRailStatusResponseSchema.parse({
        generatedAt: now(),
        consoles: deriveRailStatusFromOps(summary, snapshot),
        ...(hidden === undefined ? {} : { hiddenConsoles: hidden }),
      });
    },
  };
}

/**
 * Registers Hub's read-only cross-console CORS endpoints:
 * - `GET /api/v1/search?q=<query>&scope=<scope>`
 * - `GET /api/v1/rail-status`
 */
export function registerSearchRoutes<E extends Env>(
  app: Hono<E>,
  options: SearchRoutesOptions,
  handlers: SearchHandlers = createSearchHandlers(app, options),
): void {
  const cors = tailnetReadOnlyCors(APP_HOSTS);

  app.use("/api/v1/search", cors);
  app.use("/api/v1/rail-status", cors);

  app.get("/api/v1/search", async (context) => {
    const payload = await handlers.search(
      context.req.query(),
      context.req.raw,
      context.req.raw.signal,
    );
    return context.json(payload);
  });

  app.get("/api/v1/rail-status", async (context) => {
    const payload = await handlers.railStatus();
    context.header("Cache-Control", "private, max-age=30");
    return context.json(payload);
  });
}
