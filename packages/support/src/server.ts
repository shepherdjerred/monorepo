import {
  consoleErrorReportingFromEnv,
  createConsoleServer,
  LOOPBACK_PROXIES,
  machineToken,
  tailscaleIdentity,
  type ConsoleServer,
  type MachineCredential,
  type TrustedProxies,
} from "@shepherdjerred/console-server";
import { createBskFeedback } from "./adapters/bsk-feedback.ts";
import { appRouter } from "./router.ts";
import type { SupportStore } from "./store/index.ts";

export type AppOptions = {
  readonly store: SupportStore;
  readonly clientRoot?: string;
  readonly port?: number;
  readonly hostname?: string;
  readonly browserOrigin?: string;
  readonly bskOrigin?: string;
  readonly trustedProxies?: TrustedProxies;
  readonly repliesEnabled?: () => Promise<boolean>;
  readonly credentials?: readonly MachineCredential[];
  readonly ready?: Readonly<Record<string, () => Promise<boolean>>>;
  readonly onShutdown?: () => Promise<void>;
};

export function createApp(options: AppOptions): ConsoleServer {
  const bsk =
    options.bskOrigin === undefined
      ? undefined
      : {
          host: new URL(options.bskOrigin).host,
          app: createBskFeedback(options.bskOrigin, (event) =>
            options.store.ingest(event),
          ),
        };
  const operatorIdentity = tailscaleIdentity({
    trustedProxies: options.trustedProxies ?? LOOPBACK_PROXIES,
    required: true,
    operatorLogins: ["shepherdjerred@gmail.com"],
    publicOrigin:
      options.browserOrigin ?? "https://support.tailnet-1a49.ts.net",
  });
  return createConsoleServer({
    name: "support",
    port: options.port ?? 7486,
    hostname: options.hostname ?? "0.0.0.0",
    identity: [
      machineToken({ credentials: options.credentials ?? [] }),
      operatorIdentity,
    ],
    errorReporting: consoleErrorReportingFromEnv(),
    ...(bsk === undefined
      ? {}
      : {
          otherHosts: (request) =>
            (request.headers.get("host") ?? new URL(request.url).host) ===
            bsk.host
              ? (incoming) => bsk.app.fetch(incoming)
              : undefined,
        }),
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
      }),
    },
    middleware: (app) => {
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
