import { MailCallError } from "@shepherdjerred/mail/sender";
import { DEFAULT_MAIL_SETTINGS } from "@shepherdjerred/mail/server/config.ts";
import { createApiServer } from "@shepherdjerred/mail/server/http-api.ts";
import { createMailMetrics } from "@shepherdjerred/mail/server/metrics.ts";
import { MailStore } from "@shepherdjerred/mail/server/store.ts";
import { describe, expect, test } from "vitest";

import { readConfig } from "#infrastructure/config";
import { MailClient } from "#infrastructure/mail-client";

const base = {
  ALERTMANAGER_URL: "http://alertmanager.monitoring.svc:9093",
  ALERT_DASHBOARD_WEBHOOK_TOKEN: "a".repeat(32),
  DATABASE_URL:
    "postgresql://alert-dashboard:secret@alert-dashboard-postgresql:5432/alert_dashboard_db",
  GRAFANA_API_KEY: "viewer-token",
  GRAFANA_URL: "http://grafana.monitoring.svc:3000",
  INCIDENTS_DATABASE_URL:
    "postgresql://incidents:secret@incidents-postgresql:5432/incidents_db",
  SECURITY_DATABASE_URL:
    "postgresql://security:secret@security-postgresql:5432/security_db",
  OPS_INGEST_TOKEN: "b".repeat(32),
  PROMETHEUS_URL: "http://prometheus-operated.prometheus:9090",
};

test("Merge bootstrap and producer credentials are isolated", () => {
  const MERGE_DATABASE_URL = "postgres://localhost/merge";
  const MERGE_WORKER_TOKEN = crypto.randomUUID();
  const enabled = { ...base, MERGE_DATABASE_URL, MERGE_WORKER_TOKEN };
  expect(() => readConfig({ ...base, MERGE_DATABASE_URL })).toThrow(
    /configured together/u,
  );
  expect(() =>
    readConfig({ ...enabled, MERGE_WORKER_TOKEN: base.OPS_INGEST_TOKEN }),
  ).toThrow(/dedicated/u);
  expect(() =>
    readConfig({ ...enabled, MERGE_CI_IMAGE_PIN_TOKEN: MERGE_WORKER_TOKEN }),
  ).toThrow(/separate/u);
  const producer = crypto.randomUUID();
  expect(() =>
    readConfig({
      ...enabled,
      MERGE_CI_IMAGE_PIN_TOKEN: producer,
      MERGE_SCOUT_TIPS_TOKEN: producer,
    }),
  ).toThrow(/separate/u);
  expect(
    readConfig({ ...enabled, MERGE_CI_IMAGE_PIN_TOKEN: producer })
      .mergeProducerTokens,
  ).toEqual({ "ci-image-pin": producer });
});

test.each([
  ["neither", {}, undefined],
  ["old only", { TEMPORAL_BUGSINK_DSN: "http://old@errors.invalid/2" }, "old"],
  ["new only", { TEMPORAL_ERRORS_DSN: "http://new@errors.invalid/1" }, "new"],
  [
    "both",
    {
      TEMPORAL_ERRORS_DSN: "http://new@errors.invalid/1",
      TEMPORAL_BUGSINK_DSN: "http://old@errors.invalid/2",
    },
    "new",
  ],
  [
    "new empty",
    {
      TEMPORAL_ERRORS_DSN: "",
      TEMPORAL_BUGSINK_DSN: "http://old@errors.invalid/2",
    },
    "old",
  ],
  [
    "Hub's own DSN only",
    { ERRORS_DSN: "http://hub@errors.invalid/3" },
    undefined,
  ],
])("Temporal alert DSN: %s", (_name, env, expectedKey) => {
  const dsn = readConfig({ ...base, ...env }).TEMPORAL_ERRORS_DSN;
  expect(dsn === undefined ? undefined : new URL(dsn).username).toBe(
    expectedKey,
  );
});

describe("environment boundary", () => {
  test("email defaults off and supplies infrastructure defaults", () => {
    const config = readConfig(base);
    expect(config.EMAIL_ENABLED).toBe(false);
    expect(config.DAILY_DIGEST_QUIET_CLEAR).toBe(true);
    expect(config.PORT).toBe(7341);
    expect(config.GRAFANA_LOKI_DATASOURCE_UID).toBe("loki");
    expect(config.MAIL_DIGEST_FROM).toBeUndefined();
    expect(config.MAIL_DIGEST_TO).toBeUndefined();
    expect(
      readConfig({ ...base, DAILY_DIGEST_QUIET_CLEAR: "false" })
        .DAILY_DIGEST_QUIET_CLEAR,
    ).toBe(false);
  });

  test("requires the ops ingest token and Prometheus URL", () => {
    const { OPS_INGEST_TOKEN: _token, ...withoutToken } = base;
    expect(() => readConfig(withoutToken)).toThrow();
    expect(() => readConfig({ ...base, OPS_INGEST_TOKEN: "short" })).toThrow();
    const { PROMETHEUS_URL: _url, ...withoutPrometheus } = base;
    expect(() => readConfig(withoutPrometheus)).toThrow();
  });

  test("requires a PostgreSQL URL for Hub's primary database", () => {
    const { DATABASE_URL: _url, ...withoutDb } = base;
    expect(() => readConfig(withoutDb)).toThrow(/DATABASE_URL/u);
    expect(() =>
      readConfig({ ...base, DATABASE_URL: "file:./data/alert-dashboard.db" }),
    ).toThrow(/postgres/u);
  });

  test("requires a PostgreSQL URL for the incidents database", () => {
    const { INCIDENTS_DATABASE_URL: _url, ...withoutIncidents } = base;
    expect(() => readConfig(withoutIncidents)).toThrow(
      /INCIDENTS_DATABASE_URL/u,
    );
    expect(() =>
      readConfig({ ...base, INCIDENTS_DATABASE_URL: "file:./incidents.db" }),
    ).toThrow(/postgres/u);
  });

  test("requires a PostgreSQL URL for the security database", () => {
    const { SECURITY_DATABASE_URL: _url, ...withoutSecurity } = base;
    expect(() => readConfig(withoutSecurity)).toThrow(/SECURITY_DATABASE_URL/u);
    expect(() =>
      readConfig({ ...base, SECURITY_DATABASE_URL: "file:./security.db" }),
    ).toThrow(/postgres/u);
  });

  test("requires every Mail setting when email is enabled", () => {
    expect(() => readConfig({ ...base, EMAIL_ENABLED: "true" })).toThrow();
  });

  test("accepts RFC 5322 display-name mailboxes and defaults digest routing to incident routing", () => {
    const fallbackConfig = readConfig({
      ...base,
      EMAIL_ENABLED: "true",
      MAIL_API_URL: "http://mail.mail.svc:7371",
      MAIL_API_TOKEN: "mail-secret",
      MAIL_FROM: "Hub Alerts <alerts@sjer.red>",
      MAIL_TO: "alerts@sjer.red",
    });
    expect(fallbackConfig.MAIL_FROM).toBe("Hub Alerts <alerts@sjer.red>");
    expect(fallbackConfig.MAIL_TO).toBe("alerts@sjer.red");
    expect(fallbackConfig.MAIL_DIGEST_FROM).toBe(
      "Hub Alerts <alerts@sjer.red>",
    );
    expect(fallbackConfig.MAIL_DIGEST_TO).toBe("alerts@sjer.red");

    const splitConfig = readConfig({
      ...base,
      MAIL_API_URL: "http://mail.mail.svc:7371",
      MAIL_API_TOKEN: "mail-secret",
      MAIL_FROM: "Hub Alerts <alerts@sjer.red>",
      MAIL_TO: "alerts@sjer.red",
      MAIL_DIGEST_FROM: "Hub Digest <digests@sjer.red>",
      MAIL_DIGEST_TO: "digests@sjer.red",
    });
    expect(splitConfig.MAIL_DIGEST_FROM).toBe("Hub Digest <digests@sjer.red>");
    expect(splitConfig.MAIL_DIGEST_TO).toBe("digests@sjer.red");
  });

  test("MailClient sends over tRPC with RFC 5322 display-name sender, deduplicates, and surfaces MailCallError refusals", async () => {
    const store = MailStore.open(":memory:");
    const metrics = createMailMetrics();
    let queued = 0;
    const server = createApiServer({
      store,
      clients: {
        "alert-dashboard": {
          token: "mail-token",
          allowedFromDomains: ["sjer.red"],
        },
      },
      getSettings: async () => DEFAULT_MAIL_SETTINGS,
      onMessageQueued: () => {
        queued += 1;
      },
      metrics,
    });
    const requests: { url: URL; headers: Headers }[] = [];
    const transport = async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      const url = new URL(input instanceof Request ? input.url : input);
      requests.push({ url, headers: new Headers(init?.headers) });
      return server.app.request(input, init);
    };

    const client = new MailClient({
      baseUrl: "http://mail.mail.svc:7371/",
      token: "mail-token",
      from: "Hub Alerts <alerts@sjer.red>",
      to: "alerts@sjer.red",
      fetch: transport,
    });
    const message = {
      messageId: "<alerts-1@sjer.red>",
      subject: "Critical: Storage disk full",
      htmlBody: "<p>Disk full</p>",
      plainBody: "Disk full\n",
    };

    await client.send(message);
    await client.send(message);

    expect(requests).toHaveLength(2);
    expect(requests[0]?.url.origin).toBe("http://mail.mail.svc:7371");
    expect(requests[0]?.url.pathname).toBe("/trpc/messages.send");
    expect(requests[0]?.headers.get("authorization")).toBe("Bearer mail-token");
    expect(requests[0]?.headers.get("host")).toBeNull();

    const stored = store.listMessages({ limit: 10 }).items;
    expect(stored).toHaveLength(1);
    const detail = store.getMessageDetail(stored[0]?.id ?? "");
    expect(detail).toMatchObject({
      clientId: "alert-dashboard",
      fromHeader: "Hub Alerts <alerts@sjer.red>",
      recipients: ["alerts@sjer.red"],
      subject: "Critical: Storage disk full",
      htmlBody: "<p>Disk full</p>",
      plainBody: "Disk full\n",
      idempotencyKey: "<alerts-1@sjer.red>",
      rfcMessageId: "<alerts-1@sjer.red>",
      tag: "alert-dashboard-opening",
    });
    expect(queued).toBe(1);

    const renderedMetrics = await metrics.register.metrics();
    expect(renderedMetrics).toContain(
      'mail_api_requests_total{surface="trpc",operation="send",client_id="alert-dashboard",service="mail"} 2',
    );
    expect(renderedMetrics).not.toContain('surface="rest"');

    const unauthorized = new MailClient({
      baseUrl: "http://mail.mail.svc:7371",
      token: "wrong-token",
      from: "Hub Alerts <alerts@sjer.red>",
      to: "alerts@sjer.red",
      fetch: transport,
    });
    await expect(unauthorized.send(message)).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof MailCallError &&
        error.kind === "unauthorized" &&
        error.status === 401,
    );

    const forbidden = new MailClient({
      baseUrl: "http://mail.mail.svc:7371",
      token: "mail-token",
      from: "Hub Alerts <alerts@evil.example>",
      to: "alerts@sjer.red",
      fetch: transport,
    });
    await expect(
      forbidden.send({ ...message, messageId: "<alerts-2@sjer.red>" }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof MailCallError &&
        error.kind === "forbidden" &&
        error.status === 403,
    );

    const unreachable = new MailClient({
      baseUrl: "http://mail.mail.svc:7371",
      token: "mail-token",
      from: "Hub Alerts <alerts@sjer.red>",
      to: "alerts@sjer.red",
      fetch: async () => {
        throw new TypeError("connection refused");
      },
    });
    await expect(unreachable.send(message)).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof MailCallError &&
        error.kind === "unreachable" &&
        error.status === undefined,
    );
  });

  test("accepts optional Home Assistant URL and token", () => {
    const unconfigured = readConfig(base);
    expect(unconfigured.HOMEASSISTANT_URL).toBeUndefined();
    expect(unconfigured.HOMEASSISTANT_TOKEN).toBeUndefined();

    const configured = readConfig({
      ...base,
      HOMEASSISTANT_URL: "http://homeassistant.home.svc:8123",
      HOMEASSISTANT_TOKEN: "ha-token",
    });
    expect(configured.HOMEASSISTANT_URL).toBe(
      "http://homeassistant.home.svc:8123",
    );
    expect(configured.HOMEASSISTANT_TOKEN).toBe("ha-token");
  });
});

describe("module and proxy environment settings", () => {
  test("supplies LLM archive S3 defaults and requires all four S3 settings together", () => {
    const defaults = readConfig(base);
    expect(defaults.TEMPO_URL).toBeUndefined();
    expect(defaults.LLM_ARCHIVE_S3_PREFIX).toBe("llm");
    expect(defaults.LLM_ARCHIVE_S3_BUCKET).toBeUndefined();
    expect(defaults.S3_ENDPOINT).toBeUndefined();

    expect(() =>
      readConfig({
        ...base,
        LLM_ARCHIVE_S3_BUCKET: "llm-archive",
      }),
    ).toThrow();
    expect(() =>
      readConfig({
        ...base,
        LLM_ARCHIVE_S3_BUCKET: "llm-archive",
        S3_ENDPOINT: "http://seaweedfs-s3.seaweedfs.svc:8333",
        AWS_ACCESS_KEY_ID: "key-id",
      }),
    ).toThrow();

    const full = readConfig({
      ...base,
      TEMPO_URL: "http://tempo.tempo.svc:3200",
      LLM_ARCHIVE_S3_BUCKET: "llm-archive",
      LLM_ARCHIVE_S3_PREFIX: "prod-llm",
      S3_ENDPOINT: "http://seaweedfs-s3.seaweedfs.svc:8333",
      AWS_ACCESS_KEY_ID: "key-id",
      AWS_SECRET_ACCESS_KEY: "secret-key",
    });
    expect(full.TEMPO_URL).toBe("http://tempo.tempo.svc:3200");
    expect(full.LLM_ARCHIVE_S3_BUCKET).toBe("llm-archive");
    expect(full.LLM_ARCHIVE_S3_PREFIX).toBe("prod-llm");
    expect(full.S3_ENDPOINT).toBe("http://seaweedfs-s3.seaweedfs.svc:8333");
    expect(full.AWS_ACCESS_KEY_ID).toBe("key-id");
    expect(full.AWS_SECRET_ACCESS_KEY).toBe("secret-key");
  });

  test("accepts AGENTS_* proxy settings and rejects incomplete pairs", () => {
    const agentsOnly = readConfig({
      ...base,
      AGENTS_INTERNAL_URL: "http://agents.agents.svc:7460",
      AGENTS_HUB_TOKEN: "a".repeat(32),
      AGENTS_INGRESS_IDENTITY_DIR: "/var/run/agents",
      AGENTS_OPERATOR_LOGINS: "jerred@example.com",
    });
    expect(agentsOnly.AGENTS_INTERNAL_URL).toBe(
      "http://agents.agents.svc:7460",
    );

    expect(() =>
      readConfig({
        ...base,
        AGENTS_INTERNAL_URL: "http://agents.agents.svc:7460",
      }),
    ).toThrow(/AGENTS_HUB_TOKEN/u);
  });

  test("requires complete LLM_GATEWAY_* configuration when any LLM_GATEWAY_* variable is set", () => {
    const full = readConfig({
      ...base,
      LLM_GATEWAY_URL: "http://llm-gateway.llm.svc:7490",
      LLM_GATEWAY_ADMIN_TOKEN: "c".repeat(32),
      LLM_GATEWAY_INGRESS_IDENTITY_DIR: "/var/run/llm",
      LLM_GATEWAY_OPERATOR_LOGINS: "jerred@example.com",
    });
    expect(full.LLM_GATEWAY_URL).toBe("http://llm-gateway.llm.svc:7490");

    const fallback = readConfig({
      ...base,
      LLM_GATEWAY_URL: "http://llm-gateway.llm.svc:7490",
      LLM_GATEWAY_ADMIN_TOKEN: "c".repeat(32),
      AGENTS_INTERNAL_URL: "http://agents.agents.svc:7460",
      AGENTS_HUB_TOKEN: "d".repeat(32),
      AGENTS_INGRESS_IDENTITY_DIR: "/var/run/agents",
      AGENTS_OPERATOR_LOGINS: "jerred@example.com",
    });
    expect(fallback.LLM_GATEWAY_URL).toBe("http://llm-gateway.llm.svc:7490");

    expect(() =>
      readConfig({
        ...base,
        LLM_GATEWAY_INGRESS_IDENTITY_DIR: "/var/run/llm",
      }),
    ).toThrow(/LLM_GATEWAY_URL/u);

    expect(() =>
      readConfig({
        ...base,
        LLM_GATEWAY_OPERATOR_LOGINS: "jerred@example.com",
      }),
    ).toThrow(/LLM_GATEWAY_URL/u);
  });
});
