import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  AdminMessageDetailSchema,
  SendMessageResponseSchema,
} from "./shared/contract.ts";
import { startMailServer } from "./server/server.ts";
import { MailStore } from "./server/store.ts";

const SMOKE_TOKEN = "smoke-mail-client-token-00000000";
const MAIL_ROOT = path.join(import.meta.dirname, "..");

function execSyncChecked(
  argv: readonly string[],
  extraEnv: Record<string, string> = {},
): string {
  const proc = Bun.spawnSync([...argv], {
    cwd: MAIL_ROOT,
    env: { ...Bun.env, ...extraEnv },
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  if (!proc.success) {
    const out = proc.stderr.toString() || proc.stdout.toString();
    throw new Error(
      `Command failed (${String(proc.exitCode)}): ${argv.join(" ")}\n${out}`,
    );
  }
  return proc.stdout.toString();
}

function bootThrowawayPostgres(workDir: string): {
  readonly databaseUrl: string;
  readonly shutdown: () => void;
} {
  const binDir = execSyncChecked(["pg_config", "--bindir"]).trim();
  const pgData = path.join(workDir, "pgdata");
  execSyncChecked([
    path.join(binDir, "initdb"),
    "-D",
    pgData,
    "-U",
    "postgres",
    "--auth=trust",
    "--no-locale",
    "--encoding=UTF8",
  ]);
  execSyncChecked([
    path.join(binDir, "pg_ctl"),
    "-D",
    pgData,
    "-w",
    "-t",
    "30",
    "-l",
    path.join(workDir, "postgres.log"),
    "-o",
    `-c listen_addresses= -c unix_socket_directories=${workDir}`,
    "start",
  ]);
  return {
    databaseUrl: `postgres://postgres@localhost/postgres?host=${workDir}`,
    shutdown: () => {
      execSyncChecked([
        path.join(binDir, "pg_ctl"),
        "-D",
        pgData,
        "-m",
        "fast",
        "stop",
      ]);
    },
  };
}

function seedSmokeSqlite(sqlitePath: string): string {
  const store = MailStore.open(sqlitePath, {
    nowIso: "2026-12-16T00:00:00.000Z",
  });
  try {
    const enq = store.enqueueMessage({
      clientId: "smoke",
      protocol: "http",
      idempotencyKey: "smoke-seed-1",
      rfcMessageId: "<smoke-seed-1@sjer.red>",
      mailFrom: "alerts@sjer.red",
      recipients: ["ops@sjer.red"],
      fromHeader: "Smoke <alerts@sjer.red>",
      toHeader: "ops@sjer.red",
      subject: "Imported before cutover",
      tag: "smoke-cutover",
      plainBody: "Seeded in SQLite",
      htmlBody: null,
      headers: { subject: "Imported before cutover" },
      rawMime: new Uint8Array([
        0x53, 0x75, 0x62, 0x6a, 0x65, 0x63, 0x74, 0x3a, 0x20, 0x4f, 0x4b, 0x0d,
        0x0a, 0x0d, 0x0a, 0x00, 0xff, 0x42,
      ]),
      nowIso: "2026-12-16T00:00:00.000Z",
    });
    store.recordAttempt({
      messageId: enq.message.id,
      startedAt: "2026-12-16T00:00:01.000Z",
      finishedAt: "2026-12-16T00:00:02.000Z",
      durationMs: 25,
      outcome: "sent",
      smtpCode: 250,
      smtpResponse: "250 2.0.0 Ok",
    });
    return enq.message.id;
  } finally {
    store.close();
  }
}

const workDir = await mkdtemp(path.join(os.tmpdir(), "mail-smoke-"));
const pg = bootThrowawayPostgres(workDir);
const dbEnv = { DATABASE_URL: pg.databaseUrl };

try {
  execSyncChecked(
    ["bunx", "--no-install", "prisma", "migrate", "deploy"],
    dbEnv,
  );

  const sqlitePath = path.join(workDir, "mail.sqlite");
  const seededId = seedSmokeSqlite(sqlitePath);

  const cutoverOut = execSyncChecked(
    [
      "bun",
      "src/migration/import-sqlite.ts",
      "--from",
      sqlitePath,
      "--cutover",
    ],
    dbEnv,
  );
  if (!cutoverOut.includes('"status": "cut-over"')) {
    throw new Error(`Expected cut-over status, got: ${cutoverOut}`);
  }

  const repeatOut = execSyncChecked(
    [
      "bun",
      "src/migration/import-sqlite.ts",
      "--from",
      sqlitePath,
      "--cutover",
    ],
    dbEnv,
  );
  if (!repeatOut.includes('"status": "already-cut-over"')) {
    throw new Error(`Expected already-cut-over status, got: ${repeatOut}`);
  }

  const server = await startMailServer({
    env: {
      HOST: "127.0.0.1",
      PORT: "0",
      MAIL_API_PORT: "0",
      MAIL_SMTP_PORT: "0",
      DATABASE_URL: pg.databaseUrl,
      MAIL_CLIENTS_JSON: JSON.stringify({
        smoke: {
          token: SMOKE_TOKEN,
          allowedFromDomains: ["sjer.red"],
        },
      }),
      FASTMAIL_SMTP_HOST: "127.0.0.1",
      FASTMAIL_SMTP_PORT: "15587",
      FASTMAIL_SMTP_USERNAME: "smoke@sjer.red",
      FASTMAIL_SMTP_PASSWORD: "smoke-password",
      FEATURE_FLAGS_MODE: "disabled",
      MAIL_RELAY_ENABLED_FALLBACK: "false",
    },
  });

  try {
    const adminBase = `http://127.0.0.1:${String(server.port)}`;
    const apiBase = `http://127.0.0.1:${String(server.apiPort)}`;

    const [health, ready, metrics, page] = await Promise.all([
      fetch(`${adminBase}/healthz`),
      fetch(`${adminBase}/readyz`),
      fetch(`${adminBase}/metrics`),
      fetch(`${adminBase}/`),
    ]);

    const html = await page.text();
    if (
      !health.ok ||
      !ready.ok ||
      !metrics.ok ||
      !page.ok ||
      !html.includes('<div id="root"></div>')
    ) {
      throw new Error("Admin endpoints or SPA index check failed");
    }

    const assetPath = /src="([^"]+\.js)"/u.exec(html)?.[1];
    if (assetPath === undefined) {
      throw new Error("Bundled client JS asset path missing from index.html");
    }
    const assetRes = await fetch(new URL(assetPath, page.url));
    if (!assetRes.ok) {
      throw new Error("Bundled client JS asset failed to serve");
    }

    const importedRes = await fetch(
      `${adminBase}/api/admin/messages/${seededId}`,
    );
    if (!importedRes.ok) {
      throw new Error("Imported SQLite message not visible in PostgreSQL");
    }
    const importedDetail = AdminMessageDetailSchema.parse(
      await importedRes.json(),
    );
    if (importedDetail.attempts.length !== 1) {
      throw new Error(
        "Imported SQLite delivery attempts missing in PostgreSQL",
      );
    }

    const sendRes = await fetch(`${apiBase}/v1/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${SMOKE_TOKEN}`,
      },
      body: JSON.stringify({
        to: ["ops@sjer.red"],
        from: "Smoke <alerts@sjer.red>",
        subject: "Smoke probe",
        plainBody: "hello",
        idempotencyKey: "smoke-1",
      }),
    });
    if (sendRes.status !== 202) {
      throw new Error(
        `Expected 202 from POST /v1/messages, got ${String(sendRes.status)}`,
      );
    }

    const sent = SendMessageResponseSchema.parse(await sendRes.json());
    const receiptRes = await fetch(`${apiBase}/v1/messages/${sent.id}`, {
      headers: { authorization: `Bearer ${SMOKE_TOKEN}` },
    });
    if (!receiptRes.ok) {
      throw new Error(
        `Expected 200 from GET /v1/messages/:id, got ${String(receiptRes.status)}`,
      );
    }
  } finally {
    await server.stop(true);
  }
} finally {
  pg.shutdown();
  await rm(workDir, { recursive: true, force: true });
}
