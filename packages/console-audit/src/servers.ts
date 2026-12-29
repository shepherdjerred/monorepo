/**
 * How each console's built client is served with fixture data. Every server
 * is the console's own fixture or acceptance harness, started as it starts
 * for its Playwright suite or `dev:fixture`; Charts and CI cache carry their
 * fixtures in the client (`?fixture=demo`), so their `dist/client` is served
 * as static files.
 */
import path from "node:path";
import { z } from "zod";
import { allocateLoopbackPort, waitForHarnessReady } from "./ports.ts";

export const REPOSITORY_ROOT = path.resolve(import.meta.dirname, "../../..");

/** A fixture server that is up, and how to reach and stop it. */
export type Upstream = {
  readonly origin: string;
  /** Request headers the console needs, e.g. a fixture operator identity. */
  readonly headers?: Readonly<Record<string, string>>;
  /** Data the server returned while seeding, for building view paths. */
  readonly seeded?: Readonly<Record<string, string>>;
  /** A spawned harness's stdout log. */
  readonly stdout?: string;
  readonly stop: () => Promise<void>;
};

export type ServerSpec = {
  readonly id: string;
  /** Workspace directory, relative to the repository root. */
  readonly directory: string;
  readonly start: (logs: string) => Promise<Upstream>;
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
  return allocateLoopbackPort();
}

const READY_TIMEOUT_MS = 240_000;
const READY_POLL_MS = 250;
/** How long a harness gets to drop its databases after SIGTERM. */
const STOP_GRACE_MS = 15_000;

type SpawnOptions = {
  readonly id: string;
  /** Working directory, relative to the repository root. */
  readonly cwd: string;
  /** Package directory holding `dist/client/index.html`; defaults to `cwd`. */
  readonly directory?: string;
  readonly command: (port: number) => readonly string[];
  readonly env?: (port: number) => Readonly<Record<string, string>>;
  readonly headers?: Readonly<Record<string, string>>;
  readonly readyPath: string;
  readonly logs: string;
};

/** Starts a harness and resolves once `readyPath` answers 200 for this client. */
async function spawnHarness(options: SpawnOptions): Promise<Upstream> {
  const port = freePort();
  const origin = `http://127.0.0.1:${String(port)}`;
  const log = path.join(options.logs, `${options.id}.log`);
  const errLog = path.join(options.logs, `${options.id}.err.log`);
  const child = Bun.spawn([...options.command(port)], {
    cwd: path.join(REPOSITORY_ROOT, options.cwd),
    env: { ...baseEnv(), ...options.env?.(port) },
    stdout: Bun.file(log),
    stderr: Bun.file(errLog),
    windowsHide: true,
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
  try {
    await waitForHarnessReady({
      id: options.id,
      origin,
      readyPath: options.readyPath,
      repositoryRoot: REPOSITORY_ROOT,
      clientDir: options.directory ?? options.cwd,
      ...(options.headers === undefined ? {} : { headers: options.headers }),
      log,
      errLog,
      exitCode: () => child.exitCode,
      timeoutMs: READY_TIMEOUT_MS,
      pollMs: READY_POLL_MS,
    });
    return {
      origin,
      stop,
      stdout: log,
      ...(options.headers === undefined ? {} : { headers: options.headers }),
    };
  } catch (error) {
    await stop();
    throw error;
  }
}

/** Serves a built single-page client, falling back to its index.html. */
export function serveStaticClient(
  directory: string,
  indexReplacements?: Record<string, string>,
): Upstream {
  const root = path.resolve(REPOSITORY_ROOT, directory, "dist/client");
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url);
      if (pathname === "/healthz" || pathname === "/readyz") {
        return new Response("Not Found", { status: 404 });
      }
      const file = Bun.file(path.join(root, path.normalize(pathname)));
      const found =
        pathname !== "/" && pathname !== "/index.html" && (await file.exists());
      if (found) return new Response(file);
      const index = Bun.file(path.join(root, "index.html"));
      if (indexReplacements === undefined) return new Response(index);
      let html = await index.text();
      for (const [token, value] of Object.entries(indexReplacements)) {
        html = html.replaceAll(token, value);
      }
      return new Response(html, {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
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

const ArtifactListSchema = z.object({
  result: z.object({
    data: z.array(z.object({ id: z.string(), title: z.string() })),
  }),
});

/** Artifacts seeds after `/readyz`; its "Concept A" demo-board artifact. */
async function firstArtifact(origin: string): Promise<string> {
  const input = encodeURIComponent(JSON.stringify({ board: "demo" }));
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const response = await fetch(
      `${origin}/trpc/artifacts.list?input=${input}`,
    );
    const parsed = ArtifactListSchema.safeParse(await response.json());
    const concept = parsed.success
      ? parsed.data.result.data.find((item) => item.title === "Concept A")
      : undefined;
    if (concept !== undefined) return concept.id;
    await Bun.sleep(READY_POLL_MS);
  }
  throw new Error("artifacts fixture never listed Concept A");
}

/** A JSON line a fixture server printed on stdout before it listened. */
async function printedSeed(upstream: Upstream): Promise<unknown> {
  if (upstream.stdout === undefined) throw new Error("no stdout log");
  const output = await Bun.file(upstream.stdout).text();
  const lines = output.split("\n");
  const line = lines.find((text) => text.startsWith("{"));
  if (line === undefined) throw new Error(`no seed line in ${upstream.stdout}`);
  return JSON.parse(line);
}

const ExperimentSeedSchema = z.object({ fixtureExperimentId: z.string() });
const RunSeedSchema = z.object({
  fixtureRunIds: z.array(z.string()).min(3),
});

export const SERVERS: readonly ServerSpec[] = [
  {
    // Hub's Playwright harness, which also mounts the Incidents module.
    id: "hub",
    directory: "packages/alert-dashboard",
    start: (logs) =>
      spawnHarness({
        id: "hub",
        cwd: ".",
        directory: "packages/alert-dashboard",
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
    start: (logs) =>
      spawnHarness({
        id: "flags",
        cwd: "packages/flags",
        command: () => ["bun", "src/index.ts"],
        env: (port) => ({
          HOST: "127.0.0.1",
          PORT: String(port),
          FLAGS_TRUSTED_PROXIES: "127.0.0.1",
          FLAGS_OPERATOR_LOGINS: FIXTURE_LOGIN,
        }),
        headers: { "tailscale-user-login": FIXTURE_LOGIN },
        readyPath: "/healthz",
        logs,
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
        command: () => ["bun", "src/server/dev.ts", "--fixture"],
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
    start: (logs) =>
      spawnHarness({
        id: "feeds",
        cwd: "packages/feeds",
        command: (port) => ["bun", "src/fixture-server.ts", String(port)],
        headers: { "tailscale-user-login": FIXTURE_LOGIN },
        readyPath: "/healthz",
        logs,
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
    start: () =>
      Promise.resolve(
        serveStaticClient("packages/ci-cache", {
          __CI_CACHE_RELEASE__: "console-audit",
        }),
      ),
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
  {
    // Artifacts' in-memory demo service (its Playwright fixture).
    id: "artifacts",
    directory: "packages/artifacts",
    start: async (logs) => {
      const upstream = await spawnHarness({
        id: "artifacts",
        cwd: "packages/artifacts",
        command: (port) => ["bun", "e2e/serve-demo.ts", String(port), "0"],
        readyPath: "/readyz",
        logs,
      });
      return {
        ...upstream,
        seeded: { artifact: await firstArtifact(upstream.origin) },
      };
    },
  },
  {
    id: "experiments",
    directory: "packages/experiments",
    start: async (logs) => {
      const upstream = await spawnHarness({
        id: "experiments",
        cwd: "packages/experiments",
        command: (port) => ["bun", "src/fixture-server.ts", String(port)],
        readyPath: "/readyz",
        logs,
      });
      const seed = ExperimentSeedSchema.parse(await printedSeed(upstream));
      return { ...upstream, seeded: { experiment: seed.fixtureExperimentId } };
    },
  },
  {
    id: "test-engine",
    directory: "packages/test-engine",
    start: async (logs) => {
      const upstream = await spawnHarness({
        id: "test-engine",
        cwd: "packages/test-engine",
        command: (port) => ["bun", "src/fixture-server.ts", String(port)],
        readyPath: "/healthz",
        logs,
      });
      const seed = RunSeedSchema.parse(await printedSeed(upstream));
      const run = seed.fixtureRunIds[2];
      if (run === undefined) throw new Error("test-engine seeded no run");
      return { ...upstream, seeded: { run } };
    },
  },
  {
    id: "analytics",
    directory: "packages/analytics",
    start: (logs) =>
      spawnHarness({
        id: "analytics",
        cwd: "packages/analytics",
        command: () => ["bun", "src/server/dev.ts", "--fixture", "--no-vite"],
        env: (port) => ({ HOST: "127.0.0.1", PORT: String(port) }),
        readyPath: "/readyz",
        logs,
      }),
  },
];
