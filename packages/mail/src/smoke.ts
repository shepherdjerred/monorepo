import path from "node:path";
import { verifyConsoleSpaSmoke } from "@shepherdjerred/console-server";
import {
  assertMigrationsPresent,
  resolveMigrationsDir,
} from "@shepherdjerred/prisma-migrator";
import { SendMessageResponseSchema } from "./shared/contract.ts";
import { createMailPrismaClient } from "./server/postgres/sql.ts";
import { startMailServer } from "./server/server.ts";
import { MailStore } from "./server/store.ts";

const SMOKE_TOKEN = "smoke-mail-client-token-00000000";
const SMOKE_DATABASE_URL = "postgresql://smoke:smoke@127.0.0.1:15432/mail";

export async function runMailSmoke(
  migrationsDir: string,
  clientRoot?: string,
): Promise<void> {
  const migrationCount = await assertMigrationsPresent(migrationsDir);
  // Exercise Prisma client + pg adapter wiring in the compiled binary.
  const prisma = createMailPrismaClient(SMOKE_DATABASE_URL);
  const store = MailStore.open(":memory:", {
    nowIso: "2026-12-16T00:00:00.000Z",
  });

  const server = await startMailServer({
    store,
    ...(clientRoot === undefined ? {} : { clientRoot }),
    env: {
      HOST: "127.0.0.1",
      PORT: "0",
      MAIL_API_PORT: "0",
      MAIL_SMTP_PORT: "0",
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

    await verifyConsoleSpaSmoke({ origin: adminBase });

    const [ready, metrics] = await Promise.all([
      fetch(`${adminBase}/readyz`, { signal: AbortSignal.timeout(5000) }),
      fetch(`${adminBase}/metrics`, { signal: AbortSignal.timeout(5000) }),
    ]);
    if (!ready.ok || !metrics.ok) {
      throw new Error("mail /readyz or /metrics check failed");
    }

    const sendRes = await fetch(`${apiBase}/v1/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${SMOKE_TOKEN}`,
      },
      signal: AbortSignal.timeout(5000),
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
      signal: AbortSignal.timeout(5000),
    });
    if (!receiptRes.ok) {
      throw new Error(
        `Expected 200 from GET /v1/messages/:id, got ${String(receiptRes.status)}`,
      );
    }
  } finally {
    await server.stop(true);
    store.close();
    await prisma.$disconnect();
  }

  process.stdout.write(
    `mail smoke passed (${String(migrationCount)} migrations)\n`,
  );
}

export function resolveMailMigrationsDir(): string {
  return resolveMigrationsDir(
    "MAIL_MIGRATIONS_DIR",
    path.resolve(import.meta.dir, "../prisma/migrations"),
  );
}

if (import.meta.main) {
  const clientRoot = Bun.env["MAIL_CLIENT_ROOT"]?.trim();
  await runMailSmoke(
    resolveMailMigrationsDir(),
    clientRoot !== undefined && clientRoot.length > 0 ? clientRoot : undefined,
  );
}
