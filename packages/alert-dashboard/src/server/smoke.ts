import path from "node:path";
import { verifyConsoleSpaSmoke } from "@shepherdjerred/console-server";
import { assertMergeMigrationsPresent } from "@shepherdjerred/merge/migrate";
import {
  assertMigrationsPresent,
  resolveMigrationsDir,
} from "@shepherdjerred/prisma-migrator";

import { AlertService } from "#application/alert-service";
import { AlertmanagerClient } from "#infrastructure/alertmanager-client";
import { readConfig } from "#infrastructure/config";
import { disabledMail } from "#infrastructure/mail-client";
import { createPrismaRepositories } from "#infrastructure/prisma-repositories";
import { createApp } from "#server/app";
import { ChangeBus } from "#server/change-bus";
import { createHubOpsServices } from "#server/main";
import { Metrics } from "#server/metrics";
import { createServerModules } from "#server/modules";
import { closeModules } from "#server/platform/module";
import { systemClock } from "#shared/time";

export function resolveAlertDashboardMigrationsDir(): string {
  return resolveMigrationsDir(
    "ALERT_DASHBOARD_MIGRATIONS_DIR",
    path.resolve(import.meta.dir, "../../prisma/migrations"),
  );
}

export function resolveIncidentsMigrationsDir(): string {
  return resolveMigrationsDir(
    "INCIDENTS_MIGRATIONS_DIR",
    path.resolve(import.meta.dir, "../../../incidents/prisma/migrations"),
  );
}

export function resolveSecurityMigrationsDir(): string {
  return resolveMigrationsDir(
    "SECURITY_MIGRATIONS_DIR",
    path.resolve(import.meta.dir, "../../../security/prisma/migrations"),
  );
}

export function resolveHubMergeMigrationsDir(): string {
  return resolveMigrationsDir(
    "MERGE_MIGRATIONS_DIR",
    path.resolve(import.meta.dir, "../../../merge/src"),
  );
}

async function verifyFontAsset(origin: string): Promise<void> {
  const response = await fetch(`${origin}/`, {
    signal: AbortSignal.timeout(5000),
  });
  const body = await response.text();
  const sheetPaths = [
    ...body.matchAll(/href="(\/assets\/[^"]+\.css)"/gu),
  ].flatMap((match) => (match[1] === undefined ? [] : [match[1]]));
  if (sheetPaths.length === 0) {
    throw new Error("alert-dashboard stylesheet was not linked");
  }
  const sheets = await Promise.all(
    sheetPaths.map(async (sheetPath) => {
      const sheet = await fetch(`${origin}${sheetPath}`, {
        signal: AbortSignal.timeout(5000),
      });
      if (!sheet.ok) {
        throw new Error(`alert-dashboard stylesheet failed: ${sheetPath}`);
      }
      return sheet.text();
    }),
  );
  const fontPath = sheets
    .map(
      (css) => /\/assets\/BerkeleyMono-Regular-[\w-]+\.woff2/u.exec(css)?.[0],
    )
    .find((match) => match !== undefined);
  if (fontPath === undefined) {
    throw new Error(
      "alert-dashboard stylesheet does not reference Berkeley Mono",
    );
  }
  const font = await fetch(`${origin}${fontPath}`, {
    signal: AbortSignal.timeout(5000),
  });
  const bytes = new Uint8Array(await font.arrayBuffer());
  const contentType = font.headers.get("content-type") ?? "";
  if (
    !font.ok ||
    !contentType.includes("font/woff2") ||
    String.fromCodePoint(...bytes.slice(0, 4)) !== "wOF2"
  ) {
    throw new Error(`alert-dashboard font asset invalid: ${fontPath}`);
  }
}

export async function runAlertDashboardSmoke(
  clientRoot?: string,
): Promise<void> {
  const [hubCount, incidentsCount, securityCount, mergeCount] =
    await Promise.all([
      assertMigrationsPresent(resolveAlertDashboardMigrationsDir()),
      assertMigrationsPresent(resolveIncidentsMigrationsDir()),
      assertMigrationsPresent(resolveSecurityMigrationsDir()),
      assertMergeMigrationsPresent(resolveHubMergeMigrationsDir()),
    ]);

  const config = readConfig({
    HOST: "127.0.0.1",
    PORT: "7341",
    ALERTMANAGER_URL: "http://127.0.0.1:19093",
    ALERT_DASHBOARD_WEBHOOK_TOKEN:
      "smoke-test-token-with-at-least-32-characters",
    DATABASE_URL: "postgresql://smoke:smoke@127.0.0.1:15470/alert_dashboard_db",
    FEATURE_FLAGS_MODE: "disabled",
    GRAFANA_API_KEY: "smoke-viewer-token",
    GRAFANA_URL: "http://127.0.0.1:13000",
    INCIDENTS_DATABASE_URL:
      "postgresql://smoke:smoke@127.0.0.1:15471/incidents",
    SECURITY_DATABASE_URL:
      "postgresql://smoke:smoke@127.0.0.1:15472/security_db",
    OPS_INGEST_TOKEN: "smoke-ops-ingest-token-with-at-least-32-characters",
    MAIL_API_TOKEN: "smoke-mail-api-token",
    MAIL_API_URL: "http://127.0.0.1:17371",
    PROMETHEUS_URL: "http://127.0.0.1:19090",
  });

  const {
    ledger: repository,
    ops: opsRepository,
    ci: ciRepository,
    reports: reportRepository,
  } = createPrismaRepositories(config.DATABASE_URL);
  const service = new AlertService({
    repository,
    alertmanager: new AlertmanagerClient(config.ALERTMANAGER_URL),
    mail: disabledMail,
    homeAssistant: null,
    previews: {
      health: () => Promise.resolve(false),
      previews: () =>
        Promise.resolve({
          prometheus: { status: "unavailable", reason: "smoke" },
          loki: { status: "unavailable", reason: "smoke" },
          tempo: { status: "unavailable", reason: "smoke" },
        }),
    },
    clock: systemClock,
    emailEnabled: false,
  });
  const { series, ops, digests, reports } = createHubOpsServices({
    config,
    opsRepository,
    reportRepository,
    digestMailer: null,
  });
  const serverModules = createServerModules(
    config,
    () => null,
    undefined,
    series,
  );
  const app = createApp({
    service,
    changes: new ChangeBus(),
    metrics: new Metrics(),
    webhookToken: config.ALERT_DASHBOARD_WEBHOOK_TOKEN,
    ops,
    digests,
    reports,
    opsIngestToken: config.OPS_INGEST_TOKEN,
    ciDashboard: {
      repository: ciRepository,
      enabled: () => Promise.resolve(true),
      clock: systemClock,
    },
    modules: serverModules,
    ...(clientRoot === undefined ? {} : { clientRoot }),
  });

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: app.fetch,
  });

  try {
    const origin = `http://127.0.0.1:${String(server.port)}`;
    await verifyConsoleSpaSmoke({ origin });
    await verifyFontAsset(origin);
  } finally {
    await server.stop(true);
    await closeModules(serverModules);
    await service.disconnect();
  }

  process.stdout.write(
    `alert-dashboard smoke passed (hub: ${String(hubCount)}, incidents: ${String(incidentsCount)}, security: ${String(securityCount)}, merge: ${String(mergeCount)} migrations)\n`,
  );
}
