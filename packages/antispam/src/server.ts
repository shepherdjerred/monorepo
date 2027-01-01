import path from "node:path";
import {
  createConsoleServer,
  LOOPBACK_PROXIES,
  tailscaleIdentity,
  type ConsoleServer,
} from "@shepherdjerred/console-server";
import { z } from "zod";
import { createBehaviorConfig, DEFAULT_MAILBOX_URL } from "./config.ts";
import type { ModelClassifyFn, PipelineRuntimeFlags } from "./engine/types.ts";
import {
  createMailboxClient,
  type MailboxClientPort,
} from "./mailbox/client.ts";
import { AbuseReporter } from "./service/reporter.ts";
import type { AbuseReportingConfig } from "./service/reporter-preview.ts";
import { appRouter } from "./router.ts";
import { AntispamProcessor } from "./service/processor.ts";
import { InMemoryAntispamRepository } from "./store/memory-repository.ts";
import type { AntispamRepository } from "./store/repository.ts";

export type AppOptions = {
  /** A built client directory to serve; the API answers alone when unset. */
  readonly clientRoot?: string;
  readonly port?: number;
  readonly hostname?: string;
  readonly repository?: AntispamRepository;
  readonly mailbox?: MailboxClientPort;
  readonly processor?: AntispamProcessor;
  readonly reporter?: AbuseReporter;
  readonly reportingConfig?: AbuseReportingConfig;
  readonly getFlags?: () => Promise<PipelineRuntimeFlags>;
  readonly classifyWithModel?: ModelClassifyFn;
  readonly ready?: Readonly<Record<string, () => Promise<boolean>>>;
  readonly onShutdown?: () => Promise<void>;
};

const DEFAULT_CLIENT_ROOT = path.resolve(import.meta.dir, "../dist/client");

const ReconcileBodySchema = z.object({
  limit: z.number().int().min(1).max(1000).optional(),
});

const BackfillBodySchema = z.object({
  accountId: z.string().min(1).optional(),
  limit: z.number().int().min(1).max(500).optional(),
});

async function readOptionalJsonBody(request: Request): Promise<unknown> {
  const raw = await request.text();
  if (raw.trim().length === 0) {
    return {};
  }
  return JSON.parse(raw);
}

/**
 * First-party console server built on `@shepherdjerred/console-server`:
 * `/healthz`, `/readyz`, `/metrics`, Tailscale identity, `/trpc`, `/internal/*`, and SPA.
 */
export function createApp(options: AppOptions = {}): ConsoleServer {
  const repository = options.repository ?? new InMemoryAntispamRepository();
  const mailbox =
    options.mailbox ?? createMailboxClient({ baseUrl: DEFAULT_MAILBOX_URL });
  const getFlags =
    options.getFlags ?? createBehaviorConfig(false).pipelineFlags;
  const processor =
    options.processor ??
    new AntispamProcessor({
      repository,
      mailbox,
      getFlags,
      ...(options.classifyWithModel === undefined
        ? {}
        : { classifyWithModel: options.classifyWithModel }),
    });
  const reporter =
    options.reporter ??
    new AbuseReporter({
      repository,
      mailbox,
      config: options.reportingConfig,
    });

  return createConsoleServer({
    name: "antispam",
    port: options.port ?? 7470,
    hostname: options.hostname ?? "0.0.0.0",
    identity: [tailscaleIdentity({ trustedProxies: LOOPBACK_PROXIES })],
    trpc: {
      router: appRouter,
      createContext: ({ identity, requestId }) => ({
        identity,
        requestId,
        repository,
        processor,
        reporter,
        getFlags,
      }),
    },
    routes: (app) => {
      app.get("/api/corpus/export.jsonl", async () => {
        const labels = await repository.listTrainingLabels(10_000);
        const lines = labels
          .map((label) =>
            JSON.stringify({
              ...label,
              labeledAt: label.labeledAt.toISOString(),
            }),
          )
          .join("\n");
        const body = lines.length > 0 ? `${lines}\n` : "";
        return new Response(body, {
          status: 200,
          headers: {
            "content-type": "application/x-ndjson; charset=utf-8",
            "content-disposition":
              'attachment; filename="antispam-corpus.jsonl"',
          },
        });
      });
      app.post("/internal/reconcile", async (c) => {
        let body: unknown;
        try {
          body = await readOptionalJsonBody(c.req.raw);
        } catch {
          return c.json({ error: "Invalid JSON body" }, 400);
        }
        const parsed = ReconcileBodySchema.safeParse(body);
        if (!parsed.success) {
          return c.json({ error: "Invalid reconcile parameters" }, 400);
        }
        const result = await processor.reconcile(parsed.data.limit);
        return c.json({
          processed: result.processed,
          lastEventSeq: result.lastEventSeq.toString(),
          verdictsCreated: result.verdictsCreated,
          feedbackRecorded: result.feedbackRecorded,
        });
      });

      app.post("/internal/maintenance", async (c) => {
        const result = await processor.runMaintenance();
        return c.json(result);
      });

      app.post("/internal/backfill", async (c) => {
        let body: unknown;
        try {
          body = await readOptionalJsonBody(c.req.raw);
        } catch {
          return c.json({ error: "Invalid JSON body" }, 400);
        }
        const parsed = BackfillBodySchema.safeParse(body);
        if (!parsed.success) {
          return c.json({ error: "Invalid backfill parameters" }, 400);
        }
        const result = await processor.runShadowBackfill(
          parsed.data.accountId,
          parsed.data.limit,
        );
        return c.json(result);
      });
    },
    ...(options.ready === undefined
      ? {}
      : { health: { ready: options.ready } }),
    ...(options.onShutdown === undefined
      ? {}
      : { onShutdown: options.onShutdown }),
    ...(options.clientRoot === undefined
      ? {}
      : { staticDir: options.clientRoot }),
  });
}

export function startServer(
  port: number,
  hostname: string,
  options: Omit<AppOptions, "port" | "hostname"> = {},
) {
  const server = createApp({
    ...options,
    clientRoot: options.clientRoot ?? DEFAULT_CLIENT_ROOT,
    port,
    hostname,
  });
  return server.start();
}
