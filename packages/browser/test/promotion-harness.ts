import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll } from "vitest";
import { z } from "zod";
import {
  type AccessibilityNode,
  AccessibilitySnapshotResultSchema,
} from "#contract/accessibility-schemas.ts";
import { BrowserManager } from "#core/manager.ts";
import { createBearerScopeResolver, createBrowserApp } from "#server/app.ts";
import {
  ORIGIN,
  type PageHooks,
  promotionPagesAdapter,
} from "./promotion-pages.ts";

export const HEADLESS = { headed: false, extensions: false };
export const PROFILE = "storm-promotion-reddit";

export const ErrorBodySchema = z.object({
  error: z.string(),
  code: z.string(),
  retryable: z.boolean(),
  dispatched: z.boolean().optional(),
  details: z.record(z.string(), z.unknown()).optional(),
});

const IdSchema = z.object({ id: z.string() });

export type Reply = { readonly status: number; readonly body: unknown };

/** The /v1 API over real Chromium, called with promotion's own scope. */
export class PromotionHarness {
  private constructor(
    readonly dir: string,
    readonly manager: BrowserManager,
    readonly hooks: PageHooks,
    private readonly app: ReturnType<typeof createBrowserApp>,
  ) {}

  static async start(): Promise<PromotionHarness> {
    const dir = await mkdtemp(path.join(os.tmpdir(), "browser-promotion-"));
    const hooks: PageHooks = { afterScreenshot: null, beforeFrameTree: null };
    const manager = new BrowserManager({
      hostKind: "cluster",
      adapter: promotionPagesAdapter(hooks),
      profilesDir: path.join(dir, "profiles"),
      extensionsDir: path.join(dir, "extensions"),
      browsersDir: path.join(dir, "browsers"),
      recordingsDir: path.join(dir, "recordings"),
      reportsDir: path.join(dir, "reports"),
    });
    await manager.init();
    const app = createBrowserApp({
      manager,
      resolveScope: createBearerScopeResolver(
        new Map([
          ["promotion", "temporal"],
          ["hub", "hub"],
          ["local", "local"],
        ]),
      ),
    });
    return new PromotionHarness(dir, manager, hooks, app);
  }

  async stop(): Promise<void> {
    await this.manager.shutdown();
    await rm(this.dir, { recursive: true, force: true });
  }

  async call(
    route: string,
    options: {
      readonly body?: object;
      readonly method?: string;
      readonly token?: string;
    } = {},
  ): Promise<Reply> {
    const response = await this.app.request(route, {
      method: options.method ?? (options.body === undefined ? "GET" : "POST"),
      headers: {
        authorization: `Bearer ${options.token ?? "promotion"}`,
        "content-type": "application/json",
      },
      ...(options.body === undefined
        ? {}
        : { body: JSON.stringify(options.body) }),
    });
    const isJson =
      response.headers.get("content-type")?.includes("json") === true;
    return {
      status: response.status,
      body: await (isJson ? response.json() : response.text()),
    };
  }

  async body(route: string): Promise<unknown> {
    const reply = await this.call(route);
    return reply.body;
  }

  /** Starts a profile and returns its session ID. */
  async startProfile(name: string): Promise<string> {
    const reply = await this.call(`/v1/profiles/${name}/start`, {
      body: HEADLESS,
    });
    return IdSchema.parse(reply.body).id;
  }

  async open(page: string, profile = PROFILE): Promise<PromotionTab> {
    const tab = await this.call("/v1/tabs/open", {
      body: {
        sessionId: await this.startProfile(profile),
        url: `${ORIGIN}${page}`,
        waitUntil: "load",
      },
    });
    return new PromotionTab(this, IdSchema.parse(tab.body).id);
  }
}

export class PromotionTab {
  constructor(
    private readonly harness: PromotionHarness,
    readonly id: string,
  ) {}

  get(suffix: string): Promise<Reply> {
    return this.harness.call(`/v1/tabs/${this.id}/${suffix}`);
  }

  /** The body of a successful read. */
  async read(suffix: string): Promise<unknown> {
    const reply = await this.get(suffix);
    if (reply.status !== 200) throw new Error(JSON.stringify(reply.body));
    return reply.body;
  }

  post(suffix: string, body: object): Promise<Reply> {
    return this.harness.call(`/v1/tabs/${this.id}/${suffix}`, { body });
  }

  act(body: object): Promise<Reply> {
    return this.post("action", { checked: true, humanize: false, ...body });
  }

  async nodes(query = ""): Promise<AccessibilityNode[]> {
    const reply = await this.get(`snapshot?mode=accessibility${query}`);
    return AccessibilitySnapshotResultSchema.parse(reply.body).nodes;
  }

  async evaluate(expression: string): Promise<unknown> {
    const reply = await this.post("evaluate", { expression });
    return z.object({ result: z.unknown() }).parse(reply.body).result;
  }

  log(): Promise<unknown> {
    return this.evaluate("document.querySelector('#log').textContent");
  }

  async close(): Promise<void> {
    await this.post("close", {});
  }
}

export function requireNode(
  nodes: readonly AccessibilityNode[],
  role: string,
  name: string,
): AccessibilityNode {
  const node = nodes.find((item) => item.role === role && item.name === name);
  if (node === undefined) throw new Error(`No ${role} named "${name}"`);
  return node;
}

/** One harness for the tests of the enclosing `describe`. */
export function useHarness(): () => PromotionHarness {
  let harness: PromotionHarness | undefined;
  beforeAll(async () => {
    harness = await PromotionHarness.start();
  }, 30_000);
  afterAll(async () => {
    await harness?.stop();
  }, 30_000);
  return () => {
    if (harness === undefined) throw new Error("the harness has not started");
    return harness;
  };
}

/** Runs `check` on a fixture page in its own tab. */
export async function onPage(
  harness: PromotionHarness,
  page: string,
  check: (tab: PromotionTab) => Promise<void>,
): Promise<void> {
  const tab = await harness.open(page);
  try {
    await check(tab);
  } finally {
    await tab.close();
  }
}
