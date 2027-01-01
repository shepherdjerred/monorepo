import { Database } from "bun:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { StreamEventSchema } from "@shepherdjerred/iris-protocol/events";
import {
  IrisMessageSchema,
  type IrisMessage,
  type MessagePart,
} from "@shepherdjerred/iris-protocol/messages";
import { SessionMetaSchema } from "@shepherdjerred/iris-protocol/sessions";
import { describe, expect, test, vi } from "vitest";
import { FreeHandGatewayRunner } from "#src/brain/agent-runner.ts";
import { ensureIrisDirectories, loadDaemonConfig } from "#src/config/paths.ts";
import { ApprovalBroker } from "#src/node/approval-broker.ts";
import { createTestVault } from "#src/node/gates/gate.test-support.ts";
import { LocalJobsSeatbeltTarget } from "#src/node/seatbelt-target.ts";
import { createIrisApp } from "#src/server/app.ts";
import { irisTrpc } from "#src/server/router-helpers.ts";
import { createIrisRouter } from "#src/server/router.ts";
import { MAX_TRANSCRIBE_BYTES } from "#src/server/transcribe-routes.ts";
import {
  SEARCH_SNIPPET_MARK_END,
  SEARCH_SNIPPET_MARK_START,
  SearchSqliteIndex,
  sanitizeFts5Query,
} from "#src/store/search-index.ts";
import { FileSqliteSessionStore } from "#src/store/session-store.ts";

const makeCaller = irisTrpc.createCallerFactory(createIrisRouter());
const TS = "2026-12-28T00:00:00.000Z";
const TRANSCRIBE_URL = "http://localhost/api/transcribe";
const TOPIC = {
  modelId: "gpt-6-luna",
  modelTier: "fast" as const,
  ephemeral: false,
};

const txt = (partId: string, text: string): MessagePart => ({
  type: "text",
  partId,
  text,
  state: "done",
});

function formWith(name: string, type: string, size: number): FormData {
  const form = new FormData();
  form.append("file", new File([new Uint8Array(size)], name, { type }));
  return form;
}

function msg(
  id: string,
  sessionId: string,
  role: IrisMessage["role"],
  parts: MessagePart[],
): IrisMessage {
  return IrisMessageSchema.parse({
    id,
    localKey: id,
    sessionId,
    role,
    createdAt: TS,
    updatedAt: TS,
    seq: 1,
    parts,
  });
}

function makeMemoryIndex() {
  const db = new Database(":memory:");
  const index = new SearchSqliteIndex(db);
  index.initTables();
  const home = SessionMetaSchema.parse({
    id: "home",
    kind: "home",
    title: "Iris",
    slug: "home",
    modelId: "gpt-6-luna",
    createdAt: TS,
    updatedAt: TS,
  });
  const sessionsById = new Map([[home.id, home]]);
  return {
    db,
    index,
    run: (query: string) =>
      index.search({ query, includeArchived: true, limit: 10, sessionsById }),
  };
}

async function withSearchContext<T>(
  opts: { readonly fixtureMode: boolean; readonly llmGatewayApiKey?: string },
  fn: (ctx: {
    readonly store: FileSqliteSessionStore;
    readonly runner: FreeHandGatewayRunner;
    readonly app: ReturnType<typeof createIrisApp>;
    readonly caller: ReturnType<typeof makeCaller>;
    readonly broker: ApprovalBroker;
    readonly irisHome: string;
  }) => Promise<T>,
): Promise<T> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "iris-search-suite-"));
  const config = await loadDaemonConfig({
    irisHome: dir,
    fixtureMode: opts.fixtureMode,
    ...(opts.llmGatewayApiKey === undefined
      ? {}
      : { llmGatewayApiKey: opts.llmGatewayApiKey }),
  });
  await ensureIrisDirectories(config);
  const store = new FileSqliteSessionStore(config);
  await store.initialize();
  const runner = new FreeHandGatewayRunner({
    config,
    store,
    target: new LocalJobsSeatbeltTarget(config),
  });
  const broker = new ApprovalBroker({ config, store });
  const routerCtx = { config, store, runner, broker };
  try {
    return await fn({
      store,
      runner,
      app: createIrisApp(routerCtx),
      caller: makeCaller(routerCtx),
      broker,
      irisHome: dir,
    });
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
}

async function seedSearchTopics(
  store: FileSqliteSessionStore,
  activeId: string,
  archId: string,
): Promise<void> {
  const push = (
    sessionId: string,
    eventId: string,
    payload: Record<string, unknown>,
  ) =>
    store.appendEvent(
      StreamEventSchema.parse({
        ...payload,
        seq: store.nextSeq(sessionId),
        eventId,
        sessionId,
        timestamp: TS,
      }),
    );

  await push(archId, "e-arch", {
    type: "message_created",
    message: msg("m-arch-u1", archId, "user", [
      txt("pa", "Helios solar report"),
    ]),
  });
  await push(activeId, "e-a1", {
    type: "message_created",
    message: msg("m-act-a1", activeId, "assistant", []),
  });
  await push(activeId, "e-a2", {
    type: "text_delta",
    messageId: "m-act-a1",
    partId: "p-a1",
    delta: "Helios voltage stabilized",
    done: true,
  });
  await push(activeId, "e-a3", {
    type: "run_completed",
    messageId: "m-act-a1",
  });
  await push(activeId, "e-steer", {
    type: "turn_steered",
    previousAssistantMessageId: "m-act-a1",
    userMessage: msg("m-steer-u", activeId, "user", [
      txt("ps", "Pivot to microinverter diagnostics"),
    ]),
    nextAssistantMessage: msg("m-act-a2", activeId, "assistant", []),
  });
}

describe("SearchSqliteIndex", () => {
  test("indexes text, tools, files; skips system/empty; stems, marks snippets, and replaces upserts", () => {
    const { db, index, run } = makeMemoryIndex();
    index.upsertMessage(
      msg("m-user", "home", "user", [
        txt("t1", "Checking running services while deploying to Kubernetes"),
        {
          type: "file",
          partId: "f1",
          name: "topology-diagram.png",
          mediaType: "image/png",
          blobRef: "attachments/att-1.png",
          sizeBytes: 128,
          caption: "Rack wiring overview",
        },
      ]),
    );
    index.upsertMessage(
      msg("m-tool", "home", "assistant", [
        {
          type: "tool",
          partId: "tool-1",
          toolCallId: "c-1",
          toolName: "bash",
          summary: "Inspected ArgoCD sync latency",
          state: "output_available",
          truncatedBytes: 0,
        },
      ]),
    );
    index.upsertMessage(
      msg("m-sys", "home", "system", [txt("ts", "SystemOnlyToken")]),
    );
    index.upsertMessage(msg("m-empty", "home", "assistant", [txt("te", "  ")]));

    const stemmed = run("run deploy");
    expect(stemmed).toHaveLength(1);
    expect(stemmed[0]?.messageId).toBe("m-user");
    expect(stemmed[0]?.snippet).toContain(SEARCH_SNIPPET_MARK_START);
    expect(stemmed[0]?.snippet).toContain(SEARCH_SNIPPET_MARK_END);
    expect(run("ArgoCD")[0]?.messageId).toBe("m-tool");
    expect(run("topology wiring")[0]?.messageId).toBe("m-user");
    expect(run("SystemOnlyToken")).toEqual([]);

    index.upsertMessage(
      msg("m-tool", "home", "assistant", [txt("tr", "Replaced conclusion")]),
    );
    expect([run("ArgoCD").length, run("Replaced").length]).toEqual([0, 1]);
    db.close();
  });

  test("sanitizes punctuation, operators, quotes, and control chars safely", () => {
    const { db, index, run } = makeMemoryIndex();
    index.upsertMessage(
      msg("m-punct", "home", "user", [
        txt(
          "p1",
          "Debugging c++ templates, foo:bar namespaces, OR logic, and (test cases)",
        ),
      ]),
    );
    const probes =
      'c++|foo:bar|OR|(test|)test(|"quoted" templates|NEAR(c++ foo:bar)|NOT AND OR|\'; DROP TABLE messages_fts; --|+++ --- ()|\u{0000}\u{0007}\u{001F}'.split(
        "|",
      );
    for (const q of probes) expect(() => run(q)).not.toThrow();
    expect(sanitizeFts5Query("+++ () \u{0000}")).toBeNull();
    expect(["c++", "foo:bar", "(test"].map((q) => run(q).length)).toEqual([
      1, 1, 1,
    ]);
    db.close();
  });
});

describe("sessions.search and live sessions.list", () => {
  test("indexes incremental events, rebuilds, filters archived, and cleans deleteTopic", async () => {
    await withSearchContext(
      { fixtureMode: true },
      async ({ store, caller }) => {
        const active = await store.createTopic({ ...TOPIC, title: "Active" });
        const arch = await store.createTopic({ ...TOPIC, title: "Archived" });
        await caller.sessions.setArchived({
          sessionId: arch.id,
          archived: true,
        });
        await seedSearchTopics(store, active.id, arch.id);
        const find = (query: string, includeArchived = true, limit = 10) =>
          caller.sessions.search({ query, includeArchived, limit });

        const activeOnly = await find("Helios", false, 1);
        expect(activeOnly.hits).toMatchObject([
          { sessionId: active.id, archived: false, role: "assistant" },
        ]);
        const all = await find("Helios", true);
        expect(all.hits).toHaveLength(2);
        expect(all.hits.some((h) => h.archived)).toBe(true);
        const steered = await find("microinverter", false);
        expect(steered.hits[0]?.messageId).toBe("m-steer-u");

        await store.rebuildIndex();
        const rebuilt = await find("Helios", true);
        expect(rebuilt.hits).toHaveLength(2);

        await store.deleteTopic(active.id);
        const afterDel = await find("Helios", true);
        expect(afterDel.hits).toMatchObject([{ sessionId: arch.id }]);
      },
    );
  });

  test("enriches sessions.list with live activeStreamId and pendingApprovalCount", async () => {
    await withSearchContext(
      { fixtureMode: true },
      async ({ store, runner, caller, broker, irisHome }) => {
        const topicA = await store.createTopic({ ...TOPIC, title: "Run" });
        const topicB = await store.createTopic({ ...TOPIC, title: "Idle" });
        const spy = vi
          .spyOn(runner, "getActiveStreamId")
          .mockImplementation((id) => (id === topicA.id ? "stream-42" : null));
        const vault = await createTestVault(irisHome);
        vi.spyOn(broker.permissions, "listPendingTasks").mockImplementation(
          () => vault.client.listPendingTasks(),
        );
        for (const chatId of [topicA.id, topicA.id, topicB.id, "home"]) {
          const task = await vault.client.createTask({
            chatId,
            title: "Synthetic",
            items: [
              {
                type: "fill",
                kind: "card",
                site: "https://example.com",
                includeIdentity: false,
              },
            ],
          });
          if (chatId === topicB.id) vault.deny(task);
        }
        try {
          const sessions = await caller.sessions.list();
          const summary = Object.fromEntries(
            sessions.map((s) => [
              s.id,
              [s.activeStreamId, s.pendingApprovalCount],
            ]),
          );
          expect(summary).toEqual({
            home: [null, 1],
            [topicA.id]: ["stream-42", 2],
            [topicB.id]: [null, 0],
          });
        } finally {
          spy.mockRestore();
        }
      },
    );
  });
});

describe("POST /api/transcribe", () => {
  test("serves fixture transcripts and enforces 415/413/400/502 guards", async () => {
    await withSearchContext({ fixtureMode: true }, async ({ app }) => {
      const send = (init: RequestInit) =>
        app.request(TRANSCRIBE_URL, { method: "POST", ...init });

      for (const init of [
        { body: formWith("voice.webm", "audio/webm;codecs=opus", 4) },
        {
          headers: { "Content-Type": "audio/mp4" },
          body: new Uint8Array([4, 5, 6]),
        },
      ]) {
        const res = await send(init);
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ text: "Fixture voice transcript." });
      }

      const guardCases: readonly [RequestInit, number][] = [
        [{ headers: { "Content-Type": "text/plain" }, body: "nope" }, 415],
        [{ body: formWith("pic.png", "image/png", 2) }, 415],
        [
          { headers: { "Content-Type": "audio/wav" }, body: new Uint8Array(0) },
          413,
        ],
        [
          {
            headers: {
              "Content-Type": "audio/webm",
              "Content-Length": String(MAX_TRANSCRIBE_BYTES + 1),
            },
            body: new Uint8Array([1]),
          },
          413,
        ],
        [{ body: new FormData() }, 400],
      ];
      for (const [init, status] of guardCases) {
        const res = await send(init);
        expect(res.status).toBe(status);
      }
    });

    await withSearchContext(
      { fixtureMode: false, llmGatewayApiKey: "" },
      async ({ app }) => {
        const res = await app.request(TRANSCRIBE_URL, {
          method: "POST",
          headers: { "Content-Type": "audio/webm" },
          body: new Uint8Array([1, 2, 3]),
        });
        expect(res.status).toBe(502);
        const body = await res.json();
        expect(body).toEqual({ error: expect.stringContaining("apiKey") });
      },
    );
  });
});
