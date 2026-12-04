/**
 * How each console's built client is served with fixture data. Every server
 * is the console's own fixture or acceptance harness, started as it starts
 * for its Playwright suite or `dev:fixture`; Charts and CI cache carry their
 * fixtures in the client (`?fixture=demo`), so their `dist/client` is served
 * as static files.
 */
import path from "node:path";
import { z } from "zod";
import type { ConsoleId, ConsoleViews } from "./views.ts";

export const REPOSITORY_ROOT = path.resolve(import.meta.dirname, "../../..");

/** A fixture server that is up, and how to reach and stop it. */
export type Upstream = {
  readonly origin: string;
  /** Request headers the console needs, e.g. a fixture operator identity. */
  readonly headers?: Readonly<Record<string, string>>;
  /** Data the server returned while seeding, for building view paths. */
  readonly seeded?: Readonly<Record<string, string>>;
  readonly stop: () => Promise<void>;
};

export type ServerSpec = {
  readonly id: string;
  /** Workspace directory, relative to the repository root. */
  readonly directory: string;
  readonly start: (logs: string) => Promise<Upstream>;
};

export type ConsoleSpec = {
  readonly id: ConsoleId;
  readonly name: string;
  readonly server: string;
  readonly views: (upstream: Upstream) => ConsoleViews;
};

/** Environment a harness may need; nothing that changes what it serves. */
const INHERITED_ENV = [
  "PATH",
  "HOME",
  "USER",
  "TMPDIR",
  "LANG",
  "XDG_CACHE_HOME",
  "CI",
  "MISE_DATA_DIR",
  // @shepherdjerred/test-postgres, used by the Delivery and Tracker harnesses.
  "POSTGRES_BIN_DIR",
  "LOCAL_TEST_PG_PORT",
  "TEST_POSTGRES_DATA_ROOT",
  "DELIVERY_TEST_ADMIN_DATABASE_URL",
  "TRACKER_TEST_ADMIN_URL",
] as const;

function baseEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of INHERITED_ENV) {
    const value = Bun.env[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

export function freePort(): number {
  const listener = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      data() {
        // Only the port is wanted; nothing connects.
      },
    },
  });
  const { port } = listener;
  listener.stop(true);
  return port;
}

const READY_TIMEOUT_MS = 240_000;
const READY_POLL_MS = 250;
/** How long a harness gets to drop its databases after SIGTERM. */
const STOP_GRACE_MS = 15_000;

async function answers(url: string): Promise<boolean> {
  try {
    const response = await fetch(url);
    await response.body?.cancel();
    return response.ok;
  } catch {
    return false;
  }
}

type SpawnOptions = {
  readonly id: string;
  /** Working directory, relative to the repository root. */
  readonly cwd: string;
  readonly command: (port: number) => readonly string[];
  readonly env?: (port: number) => Readonly<Record<string, string>>;
  readonly readyPath: string;
  readonly logs: string;
};

/** Starts a harness and resolves once `readyPath` answers 200. */
async function spawnHarness(options: SpawnOptions): Promise<Upstream> {
  const port = freePort();
  const origin = `http://127.0.0.1:${String(port)}`;
  const log = path.join(options.logs, `${options.id}.log`);
  const child = Bun.spawn([...options.command(port)], {
    cwd: path.join(REPOSITORY_ROOT, options.cwd),
    env: { ...baseEnv(), ...options.env?.(port) },
    stdout: Bun.file(log),
    stderr: Bun.file(path.join(options.logs, `${options.id}.err.log`)),
  });
  const stop = async (): Promise<void> => {
    if (child.exitCode !== null) return;
    child.kill("SIGTERM");
    // A pending timer would keep Vitest's process alive after the run.
    const escalate = setTimeout(() => {
      child.kill("SIGKILL");
    }, STOP_GRACE_MS);
    await child.exited;
    clearTimeout(escalate);
  };
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(
        `${options.id} exited with ${String(child.exitCode)} before ${options.readyPath} answered; see ${log} and its .err.log`,
      );
    }
    if (await answers(`${origin}${options.readyPath}`)) return { origin, stop };
    await Bun.sleep(READY_POLL_MS);
  }
  await stop();
  throw new Error(
    `${options.id} did not answer ${options.readyPath} within ${String(READY_TIMEOUT_MS / 1000)}s; see ${log}`,
  );
}

/** Serves a built single-page client, falling back to its index.html. */
function serveStaticClient(directory: string): Upstream {
  const root = path.join(REPOSITORY_ROOT, directory, "dist/client");
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url);
      const file = Bun.file(path.join(root, path.normalize(pathname)));
      const found = pathname !== "/" && (await file.exists());
      return new Response(
        found ? file : Bun.file(path.join(root, "index.html")),
      );
    },
  });
  return {
    origin: `http://127.0.0.1:${String(server.port)}`,
    stop: () => server.stop(true),
  };
}

const FIXTURE_LOGIN = "fixture@example.com";
const MAIL_TOKEN = "console-audit-token";

const AcceptedSchema = z.object({ id: z.string() });

async function seedMail(apiPort: number): Promise<Record<string, string>> {
  const seeded: Record<string, string> = {};
  const messages = [
    { key: "report", subject: "Weekly operations report", tag: "report" },
    { key: "alert", subject: "DiskFull is firing in storage", tag: "alert" },
  ];
  for (const message of messages) {
    const response = await fetch(
      `http://127.0.0.1:${String(apiPort)}/v1/messages`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${MAIL_TOKEN}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          to: ["operator@example.com"],
          from: "Hub <hub@example.com>",
          subject: message.subject,
          htmlBody: `<p>${message.subject}.</p>`,
          plainBody: `${message.subject}.`,
          tag: message.tag,
        }),
      },
    );
    const body: unknown = await response.json();
    const accepted = AcceptedSchema.safeParse(body);
    if (response.status !== 202 || !accepted.success) {
      throw new Error(
        `mail seed failed: ${String(response.status)} ${JSON.stringify(body)}`,
      );
    }
    seeded[message.key] = accepted.data.id;
  }
  return seeded;
}

const IssuesSchema = z.object({
  items: z.array(z.object({ id: z.string() })).min(1),
});

async function firstErrorsIssue(origin: string): Promise<string> {
  const response = await fetch(`${origin}/api/v1/issues`);
  const body: unknown = await response.json();
  const issues = IssuesSchema.safeParse(body);
  if (!issues.success) {
    throw new Error(`errors fixture has no issue: ${JSON.stringify(body)}`);
  }
  const [first] = issues.data.items;
  if (first === undefined) throw new Error("errors fixture has no issue");
  return first.id;
}

export const SERVERS: readonly ServerSpec[] = [
  {
    // Hub's Playwright harness, which also mounts the Incidents module.
    id: "hub",
    directory: "packages/alert-dashboard",
    start: (logs) =>
      spawnHarness({
        id: "hub",
        cwd: ".",
        command: (port) => [
          "bun",
          "packages/alert-dashboard/e2e/server.ts",
          String(port),
        ],
        readyPath: "/healthz",
        logs,
      }),
  },
  {
    id: "delivery",
    directory: "packages/delivery",
    start: (logs) =>
      spawnHarness({
        id: "delivery",
        cwd: "packages/delivery",
        command: (port) => ["bun", "e2e/server.ts", String(port)],
        readyPath: "/readyz",
        logs,
      }),
  },
  {
    id: "errors",
    directory: "packages/errors",
    start: async (logs) => {
      const upstream = await spawnHarness({
        id: "errors",
        cwd: "packages/errors",
        command: () => ["bun", "src/server/dev.ts", "--fixture", "--no-vite"],
        env: (port) => ({ HOST: "127.0.0.1", PORT: String(port) }),
        readyPath: "/readyz",
        logs,
      });
      return {
        ...upstream,
        seeded: { issue: await firstErrorsIssue(upstream.origin) },
      };
    },
  },
  {
    // In-memory store seeded from the managed flag inventory.
    id: "flags",
    directory: "packages/flags",
    start: async (logs) => ({
      ...(await spawnHarness({
        id: "flags",
        cwd: "packages/flags",
        command: () => ["bun", "src/index.ts"],
        env: (port) => ({
          HOST: "127.0.0.1",
          PORT: String(port),
          FLAGS_TRUSTED_PROXIES: "127.0.0.1",
          FLAGS_OPERATOR_LOGINS: FIXTURE_LOGIN,
        }),
        readyPath: "/healthz",
        logs,
      })),
      headers: { "tailscale-user-login": FIXTURE_LOGIN },
    }),
  },
  {
    // The dev server's in-memory links.
    id: "golink",
    directory: "packages/golink",
    start: (logs) =>
      spawnHarness({
        id: "golink",
        cwd: "packages/golink",
        command: () => ["bun", "src/server/dev.ts"],
        env: (port) => ({
          HOST: "127.0.0.1",
          PORT: String(port),
          GOLINK_NO_VITE: "1",
        }),
        readyPath: "/readyz",
        logs,
      }),
  },
  {
    // An in-memory outbox, seeded through Mail's own send API.
    id: "mail",
    directory: "packages/mail",
    start: async (logs) => {
      const apiPort = freePort();
      const upstream = await spawnHarness({
        id: "mail",
        cwd: "packages/mail",
        command: () => ["bun", "src/index.ts"],
        env: (port) => ({
          HOST: "127.0.0.1",
          PORT: String(port),
          MAIL_API_PORT: String(apiPort),
          MAIL_CLIENTS_JSON: JSON.stringify({
            "console-audit": {
              token: MAIL_TOKEN,
              allowedFromDomains: ["*"],
            },
          }),
          MAIL_RELAY_ENABLED_FALLBACK: "false",
        }),
        readyPath: "/healthz",
        logs,
      });
      return { ...upstream, seeded: await seedMail(apiPort) };
    },
  },
  {
    id: "feeds",
    directory: "packages/feeds",
    start: async (logs) => ({
      ...(await spawnHarness({
        id: "feeds",
        cwd: "packages/feeds",
        command: (port) => ["bun", "src/fixture-server.ts", String(port)],
        readyPath: "/healthz",
        logs,
      })),
      headers: { "tailscale-user-login": FIXTURE_LOGIN },
    }),
  },
  {
    id: "charts",
    directory: "packages/charts",
    start: () => Promise.resolve(serveStaticClient("packages/charts")),
  },
  {
    id: "ci-cache",
    directory: "packages/ci-cache",
    start: () => Promise.resolve(serveStaticClient("packages/ci-cache")),
  },
  {
    id: "tracker",
    directory: "packages/tracker",
    start: (logs) =>
      spawnHarness({
        id: "tracker",
        cwd: "packages/tracker",
        command: (port) => ["bun", "e2e/server.ts", String(port)],
        readyPath: "/readyz",
        logs,
      }),
  },
];

function seededValue(upstream: Upstream, key: string): string {
  const value = upstream.seeded?.[key];
  if (value === undefined) throw new Error(`nothing seeded for ${key}`);
  return value;
}

/** Each console, the server it runs on, and its list and detail pages. */
export const CONSOLES: readonly ConsoleSpec[] = [
  {
    id: "hub",
    name: "Hub",
    server: "hub",
    views: () => ({
      list: { path: "/alerts", ready: "DiskFull" },
      detail: {
        path: `/alerts/alert_${"a".repeat(32)}`,
        ready: "Storage volume is nearly full",
      },
    }),
  },
  {
    id: "incidents",
    name: "Incidents",
    server: "hub",
    views: () => ({
      list: { path: "/incidents", ready: "INC-4" },
      detail: {
        path: "/incidents/INC-3",
        ready: "main is red: pipeline #19256 failed verify",
      },
    }),
  },
  {
    id: "delivery",
    name: "Delivery",
    server: "delivery",
    views: () => ({
      list: { path: "/deployments", ready: "Scout for LoL prod" },
      detail: {
        path: "/environments/scout-for-lol/prod",
        ready: "Recent deployments",
      },
    }),
  },
  {
    id: "errors",
    name: "Errors",
    server: "errors",
    views: (upstream) => ({
      list: { path: "/issues", ready: "scout-for-lol" },
      detail: {
        path: `/issues/${seededValue(upstream, "issue")}`,
        ready: "Stacktrace",
      },
    }),
  },
  {
    id: "flags",
    name: "Flags",
    server: "flags",
    views: () => ({
      list: { path: "/golink/prod", ready: "golink-writes-enabled" },
      detail: {
        path: "/golink/prod/golink-writes-enabled",
        ready: "golink-writes-enabled",
      },
    }),
  },
  {
    id: "golink",
    name: "Go link",
    server: "golink",
    views: () => ({
      list: { path: "/", ready: "k8s" },
      // Go link has no record page; the missing-link prompt is its detail.
      detail: { path: "/?missing=audit-probe", ready: "audit-probe" },
    }),
  },
  {
    id: "mail",
    name: "Mail",
    server: "mail",
    views: (upstream) => ({
      list: { path: "/", ready: "Weekly operations report" },
      detail: {
        path: `/messages/${seededValue(upstream, "report")}`,
        ready: "Weekly operations report",
      },
    }),
  },
  {
    id: "feeds",
    name: "Feeds",
    server: "feeds",
    views: () => ({
      list: { path: "/", ready: "Fixture entry 1" },
      // Feeds has no entry page; one feed's entries is its detail.
      detail: { path: "/feed/1", ready: "Fixture entry" },
    }),
  },
  {
    id: "charts",
    name: "Charts",
    server: "charts",
    views: () => ({
      list: { path: "/?fixture=demo", ready: "cert-manager" },
      detail: { path: "/?fixture=demo&expand=delivery", ready: "delivery" },
    }),
  },
  {
    id: "ci-cache",
    name: "CI cache",
    server: "ci-cache",
    views: () => ({
      list: { path: "/?fixture=demo", ready: "gradle" },
      detail: { path: "/?fixture=demo&ns=gradle", ready: "gradle" },
    }),
  },
  {
    id: "tracker",
    name: "Tracker",
    server: "tracker",
    views: () => ({
      list: { path: "/issues", ready: "Polish the issue creation flow" },
      detail: { path: "/issues/AI-1", ready: "Acceptance" },
    }),
  },
];
