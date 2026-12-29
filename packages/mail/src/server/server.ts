import { mkdir } from "node:fs/promises";
import path from "node:path";
import {
  httpMetrics,
  reportRepeatingFailure,
  type ConsoleServer,
} from "@shepherdjerred/console-server";
import type { InitFeatureFlagsOptions } from "@shepherdjerred/feature-flags";
import { Registry } from "prom-client";
import { createAdminServer } from "./admin-app.ts";
import type { TlsExpirySnapshot } from "./admin-operations.ts";
import {
  initMailFeatureFlags,
  loadMailConfig,
  type EnvMap,
  type MailFeatureFlagRuntime,
  type MailServerConfig,
} from "./config.ts";
import { createApiServer } from "./http-api.ts";
import { createMailMetrics, type MailMetrics } from "./metrics.ts";
import { PostgresMailStore } from "./postgres/store.ts";
import {
  RelayWorker,
  type RawMailDeliveryInput,
  type RawMailDeliveryResult,
} from "./relay.ts";
import { startSmtpServer, type RunningSmtpServer } from "./smtp-server.ts";
import { MailStore } from "./store.ts";
import type { MailRepository } from "./store-types.ts";
import { TlsCertificateLoader } from "./tls-loader.ts";

const DEFAULT_CLIENT_ROOT = path.resolve(import.meta.dir, "../../dist/client");

function resolveMailClientRoot(
  override: string | undefined,
  env: EnvMap,
): string {
  if (override !== undefined) return override;
  const configured = env["MAIL_CLIENT_ROOT"]?.trim();
  return configured !== undefined && configured.length > 0
    ? path.resolve(configured)
    : DEFAULT_CLIENT_ROOT;
}

export type StartMailServerOptions = {
  readonly env?: EnvMap;
  readonly clientRoot?: string;
  readonly store?: MailRepository;
  readonly flagProvider?: InitFeatureFlagsOptions["provider"];
  readonly sendRawMail?: (
    input: RawMailDeliveryInput,
  ) => Promise<RawMailDeliveryResult>;
};

export type RunningMailServer = {
  readonly port: number;
  readonly hostname: string | undefined;
  readonly apiPort: number | undefined;
  readonly smtpPort: number | undefined;
  readonly store: MailRepository;
  readonly relay: RelayWorker;
  readonly metrics: MailMetrics;
  readonly stop: (closeActiveConnections?: boolean) => Promise<void>;
};

function createOptionalTlsLoader(
  config: MailServerConfig,
): TlsCertificateLoader | undefined {
  if (
    config.smtpTlsCertPath === undefined ||
    config.smtpTlsKeyPath === undefined
  ) {
    return undefined;
  }
  return new TlsCertificateLoader({
    certPath: config.smtpTlsCertPath,
    keyPath: config.smtpTlsKeyPath,
  });
}

async function readTlsExpiry(
  tlsLoader: TlsCertificateLoader | undefined,
): Promise<TlsExpirySnapshot | null> {
  if (tlsLoader === undefined) {
    return null;
  }
  try {
    const material = await tlsLoader.load();
    return {
      iso: material.expiresAtIso,
      epochSeconds: material.expiresAtEpochSeconds,
    };
  } catch (error) {
    reportRepeatingFailure("mail_tls_cert_inspect_failed", error, {
      operation: "tls-cert-inspect",
      service: "mail",
    });
    return null;
  }
}

function createRelayWorker(
  config: MailServerConfig,
  store: MailRepository,
  flags: MailFeatureFlagRuntime,
  deps: {
    readonly metrics: MailMetrics;
    readonly sendRawMail: StartMailServerOptions["sendRawMail"];
  },
): RelayWorker {
  return new RelayWorker({
    store,
    fastmailHost: config.fastmailHost,
    fastmailPort: config.fastmailPort,
    ...(config.fastmailUsername === undefined
      ? {}
      : { fastmailUsername: config.fastmailUsername }),
    ...(config.fastmailPassword === undefined
      ? {}
      : { fastmailPassword: config.fastmailPassword }),
    fastmailRequireTls: config.fastmailRequireTls,
    isRelayEnabled: flags.isRelayEnabled,
    metrics: deps.metrics,
    ...(deps.sendRawMail === undefined
      ? {}
      : { sendRawMail: deps.sendRawMail }),
  });
}

type StartedListener = {
  readonly server: ConsoleServer;
  readonly port: number;
};

function startListener(server: ConsoleServer, label: string): StartedListener {
  // `RunningMailServer.stop` shuts every listener down in order, so the kit
  // does not install its own SIGTERM/SIGINT handlers.
  const listening = server.start({ handleSignals: false });
  if (listening.port === undefined) {
    void server.stop();
    throw new Error(`mail ${label} server did not bind a TCP port`);
  }
  return { server, port: listening.port };
}

function startOptionalApiServer(
  config: MailServerConfig,
  store: MailRepository,
  flags: MailFeatureFlagRuntime,
  deps: { readonly relay: RelayWorker; readonly metrics: MailMetrics },
): StartedListener | undefined {
  if (config.apiPort === undefined) {
    return undefined;
  }
  // The submission listener keeps its request histogram in its own registry
  // (two kits on one registry would share a single histogram), registered
  // into the main registry as well so `:7370/metrics` scrapes it.
  const apiRegistry = new Registry();
  const apiServer = createApiServer({
    store,
    clients: config.clients,
    getSettings: flags.getSettings,
    onMessageQueued: () => {
      deps.relay.notify();
    },
    metrics: deps.metrics,
    registry: apiRegistry,
    port: config.apiPort,
    hostname: config.host,
  });
  deps.metrics.register.registerMetric(
    httpMetrics(apiRegistry, "mail-api").duration,
  );
  const started = startListener(apiServer, "HTTP API");
  console.warn(`mail HTTP API listening on :${String(started.port)}`);
  return started;
}

async function openConfiguredStore(
  config: MailServerConfig,
  injected: MailRepository | undefined,
  retentionDays: number,
): Promise<MailRepository> {
  if (injected !== undefined) {
    return injected;
  }
  if (config.databaseUrl !== undefined) {
    return await PostgresMailStore.connect(config.databaseUrl, {
      retentionDays,
    });
  }
  if (config.databasePath !== ":memory:") {
    await mkdir(path.dirname(config.databasePath), { recursive: true });
  }
  return MailStore.open(config.databasePath, { retentionDays });
}

export async function startMailServer(
  options: StartMailServerOptions = {},
): Promise<RunningMailServer> {
  const env = options.env ?? Bun.env;
  const config = loadMailConfig(env);
  const metrics = createMailMetrics({ collectDefaults: true });
  const flags = await initMailFeatureFlags({
    config,
    env,
    metrics: metrics.featureFlags,
    ...(options.flagProvider === undefined
      ? {}
      : { provider: options.flagProvider }),
  });

  const initialSettings = await flags.getSettings();
  const ownsStore = options.store === undefined;
  const store = await openConfiguredStore(
    config,
    options.store,
    initialSettings.retentionDays,
  );

  const tlsLoader = createOptionalTlsLoader(config);
  const relay = createRelayWorker(config, store, flags, {
    metrics,
    sendRawMail: options.sendRawMail,
  });

  const httpServers: ConsoleServer[] = [];
  let smtpServer: RunningSmtpServer | undefined;

  try {
    if (config.smtpPort !== undefined) {
      smtpServer = startSmtpServer({
        hostname: config.host,
        port: config.smtpPort,
        smtpHostname: config.smtpHostname,
        store,
        clients: config.clients,
        ...(tlsLoader === undefined ? {} : { tlsLoader }),
        getSettings: flags.getSettings,
        onMessageQueued: () => {
          relay.notify();
        },
        metrics,
      });
      console.warn(
        `mail smtp submission listening on :${String(smtpServer.port)}`,
      );
    }

    const apiServer = startOptionalApiServer(config, store, flags, {
      relay,
      metrics,
    });
    if (apiServer !== undefined) {
      httpServers.push(apiServer.server);
    }

    const candidateClientRoot = resolveMailClientRoot(options.clientRoot, env);
    const clientReady = await Bun.file(
      path.join(candidateClientRoot, "index.html"),
    ).exists();

    const adminServer = createAdminServer({
      store,
      upstreamHost: config.fastmailHost,
      upstreamPort: config.fastmailPort,
      smtpListenerPort: smtpServer?.port ?? null,
      ...(smtpServer === undefined
        ? {}
        : { isSmtpReady: () => smtpServer?.isListening() ?? false }),
      getSmtpTlsCertExpiry: () => readTlsExpiry(tlsLoader),
      isRelayEnabled: flags.isRelayEnabled,
      getSettings: flags.getSettings,
      configuredClientIds: Object.keys(config.clients),
      onMessageQueued: () => {
        relay.notify();
      },
      metrics,
      ...(clientReady ? { clientRoot: candidateClientRoot } : {}),
      port: config.port,
      hostname: config.host,
    });
    const admin = startListener(adminServer, "admin");
    httpServers.push(admin.server);

    relay.start();
    relay.notify();
    console.warn(`mail admin listening on :${String(admin.port)}`);

    return {
      port: admin.port,
      hostname: config.host,
      apiPort: apiServer?.port,
      smtpPort: smtpServer?.port,
      store,
      relay,
      metrics,
      async stop(closeActiveConnections = true) {
        // First, so the relay claims nothing more while the listeners drain and
        // the last spans wait for a collector: a message claimed then could be
        // killed mid-send, requeued at the next start and sent twice.
        const relayStopped = relay.stop();
        smtpServer?.stop(closeActiveConnections);
        // The kit drains in-flight requests and ends tRPC subscriptions.
        await Promise.all([
          relayStopped,
          ...httpServers.map(async (srv) => srv.stop()),
        ]);
        await flags.shutdown();
        if (ownsStore) {
          await store.close();
        }
      },
    };
  } catch (error) {
    smtpServer?.stop(true);
    await Promise.all(httpServers.map(async (srv) => srv.stop()));
    await relay.stop();
    await flags.shutdown();
    if (ownsStore) {
      await store.close();
    }
    throw error;
  }
}
