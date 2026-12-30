import { writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseImportArgs } from "#src/cli/iris-import.ts";
import { parseChatGptJson } from "#src/import/chatgpt-parser.ts";
import { parseClaudeJson } from "#src/import/claude-parser.ts";
import {
  isAutomatedScheduledPrompt,
  parseGeminiActivityHtml,
  parseGeminiActivityJson,
} from "#src/import/gemini-parser.ts";
import { createImportTestHarness } from "#src/import/import-fixtures.test-support.ts";
import { importChatArchiveFile } from "#src/import/import-runner.ts";
import type { createIrisApp } from "#src/server/app.ts";

const harness = createImportTestHarness();

afterEach(() => harness.cleanup());

async function importSyntheticJson(
  payload: unknown,
  filename = "conversations.json",
) {
  const dir = await harness.makeTempDir("iris-state-test-");
  const filePath = path.join(dir, filename);
  await writeFile(filePath, JSON.stringify(payload), "utf8");
  const { config, store } = await harness.setupStore();
  const summary = await importChatArchiveFile({ store, config, filePath });
  return { store, summary };
}

function makeChatGptItem(input: {
  readonly id: string;
  readonly prompt: string;
  readonly createTime: number;
  readonly isArchived?: boolean;
}) {
  return {
    conversation_id: input.id,
    title: input.prompt,
    create_time: input.createTime,
    update_time: input.createTime + 60,
    ...(input.isArchived === undefined
      ? {}
      : { is_archived: input.isArchived }),
    mapping: {
      u1: {
        id: "u1",
        parent: null,
        children: [],
        message: {
          id: "u1",
          author: { role: "user" },
          create_time: input.createTime + 1,
          content: { content_type: "text", parts: [input.prompt] },
        },
      },
    },
  };
}

function makeClaudeItem(input: {
  readonly uuid: string;
  readonly text: string;
  readonly createdAt: string;
  readonly isArchived?: boolean;
  readonly archivedAt?: string;
}) {
  return {
    uuid: input.uuid,
    name: input.text,
    created_at: input.createdAt,
    updated_at: input.createdAt,
    ...(input.isArchived === undefined
      ? {}
      : { is_archived: input.isArchived }),
    ...(input.archivedAt === undefined
      ? {}
      : { archived_at: input.archivedAt }),
    chat_messages: [
      {
        uuid: `${input.uuid}-m1`,
        sender: "human",
        text: input.text,
        created_at: input.createdAt,
      },
    ],
  };
}

function makeGeminiRecord(
  title: string,
  time: string,
  answer: string,
  detail?: { readonly name?: string; readonly url?: string },
) {
  return {
    header: "Gemini Apps",
    title,
    time,
    safeHtmlItem: [{ html: `<p>${answer}</p>` }],
    ...(detail === undefined ? {} : { details: [detail] }),
  };
}

const SYNTHETIC_CHATGPT_MIX = [
  makeChatGptItem({
    id: "cgpt-archived-1",
    prompt: "Draft SQL index plan",
    createTime: 1_740_000_000,
    isArchived: true,
  }),
  makeChatGptItem({
    id: "cgpt-active-false",
    prompt: "Check deploy queue",
    createTime: 1_740_001_000,
    isArchived: false,
  }),
  makeChatGptItem({
    id: "cgpt-active-omitted",
    prompt: "Compare cache TTLs",
    createTime: 1_740_002_000,
  }),
];

const SYNTHETIC_CLAUDE_MIX = [
  makeClaudeItem({
    uuid: "claude-normal-1",
    text: "Outline benchmark plan",
    createdAt: "2025-12-01T10:00:00Z",
  }),
  makeClaudeItem({
    uuid: "claude-archived-flag",
    text: "Old migration checklist",
    createdAt: "2025-12-01T11:00:00Z",
    isArchived: true,
  }),
  makeClaudeItem({
    uuid: "claude-archived-ts",
    text: "Completed sprint retro",
    createdAt: "2025-12-01T12:00:00Z",
    archivedAt: "2025-12-02T00:00:00Z",
  }),
];

describe("Source archive state preservation", () => {
  it("preserves ChatGPT is_archived=true vs false/omitted by default", async () => {
    const parsed = parseChatGptJson(JSON.stringify(SYNTHETIC_CHATGPT_MIX));
    expect(parsed.errors).toEqual([]);
    expect(parsed.conversations.map((c) => [c.externalId, c.archived])).toEqual(
      [
        ["cgpt-archived-1", true],
        ["cgpt-active-false", false],
        ["cgpt-active-omitted", false],
      ],
    );

    const { store } = await importSyntheticJson(SYNTHETIC_CHATGPT_MIX);
    const byExtId = new Map(store.listSessions().map((s) => [s.externalId, s]));
    expect(byExtId.get("cgpt-archived-1")?.archivedAt).not.toBeNull();
    expect(byExtId.get("cgpt-active-false")?.archivedAt).toBeNull();
    expect(byExtId.get("cgpt-active-omitted")?.archivedAt).toBeNull();
    store.close();
  });

  it("preserves Claude default active vs is_archived and archived_at", async () => {
    const parsed = parseClaudeJson(JSON.stringify(SYNTHETIC_CLAUDE_MIX));
    expect(parsed.errors).toEqual([]);
    expect(parsed.conversations.map((c) => [c.externalId, c.archived])).toEqual(
      [
        ["claude-normal-1", false],
        ["claude-archived-flag", true],
        ["claude-archived-ts", true],
      ],
    );

    const { store } = await importSyntheticJson(SYNTHETIC_CLAUDE_MIX);
    const byExtId = new Map(store.listSessions().map((s) => [s.externalId, s]));
    expect(byExtId.get("claude-normal-1")?.archivedAt).toBeNull();
    expect(byExtId.get("claude-archived-flag")?.archivedAt).not.toBeNull();
    expect(byExtId.get("claude-archived-ts")?.archivedAt).not.toBeNull();
    store.close();
  });
});

describe("Gemini thread grouping by details[].url and automated scheduled actions", () => {
  it("detects automated scheduled prompts accurately", () => {
    expect(
      isAutomatedScheduledPrompt(
        'Live Prompt <Automated scheduled action execution: "Heartbeat">',
      ),
    ).toBe(true);
    expect(
      isAutomatedScheduledPrompt(
        'Automated scheduled action execution: "Daily Digest"',
      ),
    ).toBe(true);
    expect(
      isAutomatedScheduledPrompt(
        'Explain "Automated scheduled action execution:" in this log',
      ),
    ).toBe(false);
    expect(isAutomatedScheduledPrompt("Explain Raft consensus election")).toBe(
      false,
    );
  });

  it("keeps distinct automated IDs on same timestamp/prompt and reads HTML chat URLs only from caption metadata", () => {
    const autoRecords = [
      makeGeminiRecord(
        'Live Prompt <Automated scheduled action execution: "Heartbeat">',
        "2026-01-12T08:00:00Z",
        "Run 1",
        { url: "https://gemini.google.com/app/000000000000aaaa" },
      ),
      makeGeminiRecord(
        'Live Prompt <Automated scheduled action execution: "Heartbeat">',
        "2026-01-12T08:00:00Z",
        "Run 2",
        { url: "https://gemini.google.com/app/000000000000bbbb" },
      ),
      makeGeminiRecord(
        'Live Prompt <Automated scheduled action execution: "Heartbeat">',
        "2026-01-12T08:00:00Z",
        "URL-less 1",
      ),
      makeGeminiRecord(
        'Live Prompt <Automated scheduled action execution: "Heartbeat">',
        "2026-01-12T08:00:00Z",
        "URL-less 2",
      ),
    ];
    const autoParsed = parseGeminiActivityJson(JSON.stringify(autoRecords));
    expect(
      new Set(autoParsed.conversations.map((c) => c.externalId)).size,
    ).toBe(4);

    const html = [
      '<div class="outer-cell"><div class="content-cell mdl-typography--body-1">Prompted See https://gemini.google.com/app/000000000000cccc<br>Jan 1, 2026, 1:00:00 PM UTC<br><p>One</p></div><div class="content-cell mdl-typography--caption"><a href="https://gemini.google.com/app/000000000000aaaa">Chat</a></div></div>',
      '<div class="outer-cell"><div class="content-cell mdl-typography--body-1">Prompted Also https://gemini.google.com/app/000000000000cccc<br>Jan 3, 2026, 1:00:00 PM UTC<br><p>Two</p></div><div class="content-cell mdl-typography--caption"><a href="https://gemini.google.com/app/000000000000bbbb">Chat</a></div></div>',
    ].join("");
    const htmlParsed = parseGeminiActivityHtml(html);
    expect(htmlParsed.conversations.map((c) => c.externalId)).toEqual([
      "gemini-app-000000000000aaaa",
      "gemini-app-000000000000bbbb",
    ]);
  });

  it("separates distinct chat URLs 2m apart, merges same URL 3h apart, archives isolated Heartbeats, and uses 10m fallback for URL-less prompts", async () => {
    const urlA = "https://gemini.google.com/app/000000000000aaaa";
    const records = [
      makeGeminiRecord(
        "Prompted Design event bus schema",
        "2026-01-10T10:00:00Z",
        "Use immutable envelopes.",
        { name: "Gemini", url: urlA },
      ),
      makeGeminiRecord(
        'Live Prompt <Automated scheduled action execution: "Heartbeat"> check status',
        "2026-01-10T10:01:00Z",
        "All systems nominal.",
        { name: "Gemini", url: urlA },
      ),
      makeGeminiRecord(
        "Prompted Summarize weekly metrics",
        "2026-01-10T10:02:00Z",
        "Latency dropped 12%.",
        { name: "From https://gemini.google.com/app/000000000000bbbb" },
      ),
      makeGeminiRecord(
        'Prompted Automated scheduled action execution: "Heartbeat" second run',
        "2026-01-10T10:02:30Z",
        "Second nominal check.",
      ),
      makeGeminiRecord(
        "Prompted Mobile quick question one",
        "2026-01-10T10:03:00Z",
        "Quick answer one.",
      ),
      makeGeminiRecord(
        "Prompted Mobile follow up within ten minutes",
        "2026-01-10T10:11:00Z",
        "Quick answer two.",
      ),
      makeGeminiRecord(
        "Prompted Separate mobile question after fifteen minutes",
        "2026-01-10T10:26:00Z",
        "Separate answer.",
      ),
      makeGeminiRecord(
        "Prompted Add retry policy to event bus",
        "2026-01-10T13:00:00Z",
        "Use exponential backoff.",
        {
          name: "Gemini",
          url: "https://gemini.google.com/app/000000000000AAAA?hl=en",
        },
      ),
    ];

    const parsed = parseGeminiActivityJson(JSON.stringify(records));
    expect(parsed.errors).toEqual([]);
    expect(parsed.conversations).toHaveLength(6);

    const chatA = parsed.conversations.find(
      (c) => c.externalId === "gemini-app-000000000000aaaa",
    );
    expect(chatA?.archived).toBe(false);
    expect(chatA?.messages.map((m) => m.text)).toEqual([
      "Design event bus schema",
      "Use immutable envelopes.",
      "Add retry policy to event bus",
      "Use exponential backoff.",
    ]);

    const chatB = parsed.conversations.find(
      (c) => c.externalId === "gemini-app-000000000000bbbb",
    );
    expect(chatB?.archived).toBe(false);
    expect(chatB?.messages).toHaveLength(2);

    const automated = parsed.conversations.filter((c) => c.archived === true);
    expect(automated).toHaveLength(2);
    expect(
      automated.every(
        (c) =>
          c.messages.length === 2 && c.externalId.startsWith("gemini-auto-"),
      ),
    ).toBe(true);

    const untagged = parsed.conversations.filter(
      (c) =>
        !c.externalId.startsWith("gemini-app-") &&
        !c.externalId.startsWith("gemini-auto-"),
    );
    expect(untagged.map((c) => [c.archived, c.messages.length])).toEqual([
      [false, 4],
      [false, 2],
    ]);

    const { store, summary } = await importSyntheticJson(
      records,
      "MyActivity.json",
    );
    expect(summary).toMatchObject({ format: "gemini", importedCount: 6 });

    const geminiSessions = store
      .listSessions()
      .filter((s) => s.externalSource === "gemini");
    expect(geminiSessions.filter((s) => s.archivedAt === null)).toHaveLength(4);
    expect(geminiSessions.filter((s) => s.archivedAt !== null)).toHaveLength(2);
    store.close();
  });
});

function postImport(
  app: ReturnType<typeof createIrisApp>,
  payload: unknown,
  archived?: string,
) {
  const form = new FormData();
  form.append(
    "file",
    new File([JSON.stringify(payload)], "conversations.json", {
      type: "application/json",
    }),
  );
  if (archived !== undefined) form.append("archived", archived);
  return app.request("/api/import", { method: "POST", body: form });
}

describe("HTTP /api/import archived modes & CLI flags", () => {
  it("supports preserve (default), true, false, and rejects invalid archived form values", async () => {
    const { store, app } = await harness.setupApp();

    const defaultRes = await postImport(app, SYNTHETIC_CHATGPT_MIX);
    expect(defaultRes.status).toBe(200);
    const byExtId = new Map(store.listSessions().map((s) => [s.externalId, s]));
    expect(byExtId.get("cgpt-archived-1")?.archivedAt).not.toBeNull();
    expect(byExtId.get("cgpt-active-false")?.archivedAt).toBeNull();

    const badRes = await postImport(app, [], "invalid-mode");
    expect(badRes.status).toBe(400);

    const activeRes = await postImport(app, SYNTHETIC_CLAUDE_MIX, "false");
    expect(activeRes.status).toBe(200);
    const claudeSessions = store
      .listSessions()
      .filter((s) => s.externalSource === "claude");
    expect(claudeSessions).toHaveLength(3);
    expect(claudeSessions.every((s) => s.archivedAt === null)).toBe(true);

    const archiveAllRes = await postImport(
      app,
      [
        makeChatGptItem({
          id: "cgpt-force-arch",
          prompt: "Force archive check",
          createTime: 1_740_003_000,
          isArchived: false,
        }),
      ],
      "true",
    );
    expect(archiveAllRes.status).toBe(200);
    const forced = store
      .listSessions()
      .find((s) => s.externalId === "cgpt-force-arch");
    expect(forced?.archivedAt).not.toBeNull();
    store.close();
  });

  it("parses default preserve, --archived, --unarchived, and rejects conflicting flags", () => {
    expect(parseImportArgs(["export.zip"]).archivedMode).toBe("preserve");
    expect(parseImportArgs(["--archived", "export.zip"]).archivedMode).toBe(
      "archive_all",
    );
    expect(parseImportArgs(["--unarchived", "export.zip"]).archivedMode).toBe(
      "active_all",
    );
    expect(
      parseImportArgs(["--archived", "--unarchived", "export.zip"]).error,
    ).toContain("Cannot combine --archived and --unarchived");
  });
});
