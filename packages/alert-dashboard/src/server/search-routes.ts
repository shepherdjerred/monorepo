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
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import type { Hono } from "hono";
import { z } from "zod";

import type { AlertService } from "#application/alert-service";
import { readHiddenConsoles } from "./hidden-consoles.ts";
import {
  deriveRailStatusFromOps,
  type RailStatusSnapshot,
} from "./rail-status.ts";
import {
  PER_SOURCE_LIMIT,
  absoluteHref,
  searchAgentsSource,
  searchCatalogServices,
  searchDeliverySource,
  searchErrorsSource,
  searchExperimentsSource,
  searchInternalIncidents,
  searchInternalSecurity,
  searchTrackerSource,
  type FetchLike,
  type InternalRequestFn,
} from "./search-sources.ts";

export const SEARCH_SCOPES = [
  "all",
  "services",
  "tracker",
  "incidents",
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
  readonly fetch?: FetchLike | undefined;
  readonly sourceTimeoutMs?: number | undefined;
};

export type SearchAlertPort = Pick<AlertService, "listAlerts" | "openCounts">;
export type SearchOpsPort = {
  readonly freshSnapshot: (
    includeStale?: boolean,
  ) => Promise<RailStatusSnapshot>;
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

async function runSource(params: {
  readonly name: string;
  readonly parentSignal: AbortSignal;
  readonly timeoutMs: number;
  readonly degraded: string[];
  readonly load: (
    signal: AbortSignal,
  ) => Promise<readonly HubFederatedSearchItem[]>;
}): Promise<readonly HubFederatedSearchItem[]> {
  const controller = new AbortController();
  const abortFromParent = (): void => {
    controller.abort(params.parentSignal.reason);
  };
  if (params.parentSignal.aborted) {
    abortFromParent();
  } else {
    params.parentSignal.addEventListener("abort", abortFromParent, {
      once: true,
    });
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<{ readonly ok: false }>((resolve) => {
    timer = setTimeout(() => {
      controller.abort(
        new DOMException("Source search timed out", "TimeoutError"),
      );
      resolve({ ok: false });
    }, params.timeoutMs);
  });
  const runLoad = async (): Promise<
    | { readonly ok: true; readonly items: readonly HubFederatedSearchItem[] }
    | { readonly ok: false }
  > => {
    try {
      return { ok: true, items: await params.load(controller.signal) };
    } catch {
      return { ok: false };
    }
  };
  try {
    const outcome = await Promise.race([runLoad(), deadline]);
    if (outcome.ok) return outcome.items;
    params.degraded.push(params.name);
    return [];
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    params.parentSignal.removeEventListener("abort", abortFromParent);
  }
}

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
    params.scope === "all" &&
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

export function createSearchHandlers(
  app: Hono,
  options: SearchRoutesOptions,
): SearchHandlers {
  const services = options.services ?? new ServiceIndex();
  const upstreams = options.upstreams ?? {};
  const fetchImpl: FetchLike = upstreams.fetch ?? globalThis.fetch;
  const timeoutMs = upstreams.sourceTimeoutMs ?? SOURCE_TIMEOUT_MS;
  const now = options.now ?? (() => Temporal.Now.instant().toString());
  const internalRequest: InternalRequestFn =
    options.internalRequest ??
    ((path: string, signal: AbortSignal) =>
      Promise.resolve(
        app.request(
          new Request(new URL(path, "http://hub.internal").toString(), {
            method: "GET",
            headers: { accept: "application/json" },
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

      if (scope === "all") {
        add("security", (signal) =>
          searchInternalSecurity(internalRequest, parsed.q, signal),
        );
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
          return items.map((alert) => ({
            id: `alert:${alert.id}`,
            category:
              alert.labels["category"] === "household" ? "House" : "Alerts",
            label: alert.summary,
            detail: `${alert.alertname} · ${alert.lifecycleState}`,
            href: absoluteHref(
              APP_HOSTS.hub,
              `/alerts/${encodeURIComponent(alert.id)}`,
            ),
            icon: "bell-ring",
          }));
        });
      }

      const settled = await Promise.all(tasks);
      return HubFederatedSearchResponseSchema.parse({
        results: settled.flat(),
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
export function registerSearchRoutes(
  app: Hono,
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
