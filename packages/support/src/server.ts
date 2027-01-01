import {
  consoleErrorReportingFromEnv,
  createConsoleServer,
  LOOPBACK_PROXIES,
  machineToken,
  tailscaleIdentity,
  type ConsoleServer,
  type ConsoleEnv,
  type MachineCredential,
  type TrustedProxies,
} from "@shepherdjerred/console-server";
import type { TrackerLifecycleReader } from "@shepherdjerred/ops-model/support/tracker-lifecycle.ts";
import type { TrackerIssueClient } from "@shepherdjerred/ops-model/support/tracker-issues.ts";
import { missingScoutCredentials } from "./access.ts";
import type { CodeDraftGenerator } from "./code-drafts/generate.ts";
import { appRouter } from "./router.ts";
import type { SupportStore } from "./store/index.ts";
import type { Hono } from "hono";

export const SUPPORT_BROWSER_ORIGIN = "https://support.tailnet-1a49.ts.net";

export type AppOptions = {
  readonly store: SupportStore;
  readonly clientRoot?: string;
  readonly port?: number;
  readonly hostname?: string;
  readonly browserOrigin?: string;
  readonly trustedProxies?: TrustedProxies;
  readonly repliesEnabled?: () => Promise<boolean>;
  readonly codeDrafts?: CodeDraftGenerator | undefined;
  readonly codeDraftsEnabled?: () => Promise<boolean>;
  readonly trackerLifecycle?: TrackerLifecycleReader | undefined;
  readonly trackerIssues?: TrackerIssueClient | undefined;
  readonly credentials?: readonly MachineCredential[];
  readonly ready?: Readonly<Record<string, () => Promise<boolean>>>;
  readonly onShutdown?: () => Promise<void>;
  readonly moderationRoutes?: (app: Hono<ConsoleEnv>) => void;
};

export function createApp(options: AppOptions): ConsoleServer {
  const credentials = options.credentials ?? [];
  const operatorIdentity = tailscaleIdentity({
    trustedProxies: options.trustedProxies ?? LOOPBACK_PROXIES,
    required: true,
    operatorLogins: ["shepherdjerred@gmail.com"],
    publicOrigin: options.browserOrigin ?? SUPPORT_BROWSER_ORIGIN,
  });
  return createConsoleServer({
    name: "support",
    port: options.port ?? 7486,
    hostname: options.hostname ?? "0.0.0.0",
    identity: [machineToken({ credentials }), operatorIdentity],
    errorReporting: consoleErrorReportingFromEnv(),
    maxRequestBodySize: 128 * 1024,
    trpc: {
      router: appRouter,
      maxBodyBytes: 128 * 1024,
      createContext: ({ identity, requestId, request }) => ({
        identity,
        requestId,
        request,
        store: options.store,
        repliesEnabled: options.repliesEnabled ?? (() => Promise.resolve(true)),
        codeDrafts: options.codeDrafts,
        trackerLifecycle: options.trackerLifecycle,
        trackerIssues: options.trackerIssues,
        missingScoutCredentials: (environment) =>
          missingScoutCredentials(credentials, environment),
        codeDraftsEnabled:
          options.codeDraftsEnabled ?? (() => Promise.resolve(false)),
      }),
    },
    middleware: (app) => {
      options.moderationRoutes?.(app);
      app.use("/trpc/*", async (c, next) => {
        await next();
        c.header("Cache-Control", "private, no-store");
      });
    },
    health: { ready: options.ready ?? {} },
    onShutdown: async () => {
      await options.onShutdown?.();
    },
    ...(options.clientRoot === undefined
      ? {}
      : { staticDir: options.clientRoot }),
  });
}
