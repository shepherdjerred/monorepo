/**
 * `@shepherdjerred/security/hub-server`: the Hub server module. The returned
 * object is structurally a Hub `ServerModule` (`id`, `register`, `trpc`,
 * `ready`, `close`); Hub's adapter checks it with `satisfies`, so this
 * package never imports alert-dashboard.
 */
import { DEFAULT_SSE_HEARTBEAT_MS } from "@shepherdjerred/console-server";
import type { Hono } from "hono";
import { SECURITY_MODULE_ID } from "#shared/contract.ts";
import { createInMemorySecurityRepository } from "#infrastructure/in-memory-repository.ts";
import {
  createPrismaSecurityRepository,
  createSecurityDatabase,
} from "#infrastructure/prisma-repository.ts";
import type { SecurityRepository } from "#infrastructure/repository.ts";
import {
  createSecurityEventBus,
  type SecurityEventBus,
} from "#server/event-bus.ts";
import { seedFixtureSecurityData } from "#server/fixture-seed.ts";
import {
  createFindingMentionsFetcher,
  type FetchFindingMentions,
  type MentionsFetch,
} from "#server/mentions.ts";
import {
  securityRouter,
  type SecurityContext,
  type SecurityRouter,
} from "#server/router.ts";
import { registerSecurityRoutes } from "#server/routes.ts";
import {
  createSecurityService,
  type SecurityService,
} from "#server/service.ts";
import { viewerFromRequest } from "#server/viewer.ts";

export const DEFAULT_SECURITY_DATABASE_URL =
  "postgres://postgres@127.0.0.1:5471/security";

export type SecurityHubServerOptions = (
  | { readonly repository: SecurityRepository }
  /** `SECURITY_DATABASE_URL` in Hub's environment. */
  | { readonly databaseUrl: string }
) & {
  readonly clock?: () => Date;
  readonly verifyOperator?:
    | ((
        request: Request,
      ) => ReturnType<NonNullable<SecurityContext["verifyOperator"]>>)
    | undefined;
  readonly heartbeatMs?: number;
  readonly trackerApiUrl?: string | undefined;
  readonly incidentsApiUrl?: string | undefined;
  readonly mentionsTimeoutMs?: number | undefined;
  readonly mentionsFetch?: MentionsFetch | undefined;
  readonly fetchFindingMentions?: FetchFindingMentions | undefined;
};

export type SecurityHubServer = {
  readonly id: typeof SECURITY_MODULE_ID;
  readonly register: (app: Hono) => void;
  readonly trpc: {
    readonly router: SecurityRouter;
    readonly createContext: (request: Request) => SecurityContext;
  };
  readonly ready: () => Promise<boolean>;
  readonly close: () => Promise<void>;
  readonly service: SecurityService;
  readonly bus: SecurityEventBus;
};

export function createSecurityHubServer(
  options: SecurityHubServerOptions,
): SecurityHubServer {
  const repository =
    "repository" in options
      ? options.repository
      : createPrismaSecurityRepository(
          createSecurityDatabase(options.databaseUrl),
        );
  const bus = createSecurityEventBus();
  const fetchFindingMentions =
    options.fetchFindingMentions ??
    createFindingMentionsFetcher({
      trackerApiUrl:
        options.trackerApiUrl ??
        Bun.env["TRACKER_API_URL"] ??
        Bun.env["TRACKER_INTERNAL_URL"] ??
        Bun.env["TRACKER_URL"],
      incidentsApiUrl:
        options.incidentsApiUrl ??
        Bun.env["INCIDENTS_API_URL"] ??
        Bun.env["INCIDENTS_URL"],
      timeoutMs: options.mentionsTimeoutMs,
      fetchImpl: options.mentionsFetch,
    });
  const service = createSecurityService({
    repository,
    bus,
    clock: options.clock ?? (() => new Date()),
    newId: () => crypto.randomUUID(),
    fetchFindingMentions,
  });
  return {
    id: SECURITY_MODULE_ID,
    register: (app) => {
      registerSecurityRoutes(app, {
        bus,
        service,
        heartbeatMs: options.heartbeatMs ?? DEFAULT_SSE_HEARTBEAT_MS,
      });
    },
    trpc: {
      router: securityRouter,
      createContext: (request) => ({
        service,
        viewer: viewerFromRequest(request),
        ...operatorContext(options.verifyOperator, request),
      }),
    },
    ready: () => service.ready(),
    close: () => service.close(),
    service,
    bus,
  };
}

function operatorContext(
  verify: SecurityHubServerOptions["verifyOperator"],
  request: Request,
) {
  return verify === undefined ? {} : { verifyOperator: () => verify(request) };
}

export type SecurityFixtureOptions = Omit<
  SecurityHubServerOptions,
  "repository" | "databaseUrl"
>;

/**
 * An in-memory security module seeded with realistic attack-surface data for
 * `shepherdjerred/monorepo` and `dotfiles`, used by Hub's `dev:fixture` and
 * Playwright suites.
 */
export async function createSecurityFixtureHubServer(
  options: SecurityFixtureOptions = {},
): Promise<SecurityHubServer> {
  const clock = options.clock ?? (() => new Date());
  let seedNow: Date | null = null;
  const server = createSecurityHubServer({
    ...options,
    verifyOperator:
      options.verifyOperator ??
      (() => Promise.resolve({ login: "operator@example.com" })),
    trackerApiUrl: options.trackerApiUrl ?? "",
    incidentsApiUrl: options.incidentsApiUrl ?? "",
    repository: createInMemorySecurityRepository(),
    clock: () => seedNow ?? clock(),
  });
  await seedFixtureSecurityData(server.service, {
    now: clock(),
    setClock: (value) => {
      seedNow = value;
    },
  });
  seedNow = null;
  return server;
}
