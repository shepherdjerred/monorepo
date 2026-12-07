import type {
  QueuedCommand,
  SyncResponse,
} from "@shepherdjerred/facet-protocol";
import { afterEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { project, task, voiceNote } from "#workspace/fixtures.ts";
import { LOCAL_INBOX_ID } from "./local-projection.ts";
import { memoryStore } from "./session-test-store.ts";
import type { SyncFetch } from "./sync.ts";
import { WorkspaceEngine } from "./workspace-engine.ts";
import {
  createWorkspace,
  LOCAL_WORKSPACE_KEY,
  migrateWorkspaceRecordV1ToV2,
  type WorkspaceRecord,
  type WorkspaceStorage,
} from "./workspace-storage.ts";
import { newEntry } from "./workspace-sync.ts";

type InstrumentedWorkspaceStorage = WorkspaceStorage & {
  counts: {
    workspaceWrites: number;
    draftWrites: number;
    attachmentWrites: number;
  };
};

function bucket<T>(
  root: Map<string, Map<string, T>>,
  key: string,
): Map<string, T> {
  let map = root.get(key);
  if (map === undefined) {
    map = new Map<string, T>();
    root.set(key, map);
  }
  return map;
}

function memoryWorkspace(): InstrumentedWorkspaceStorage {
  const records = new Map<string, WorkspaceRecord>();
  const drafts = new Map<string, Map<string, unknown>>();
  const attachments = new Map<string, Map<string, string>>();
  const counts = { workspaceWrites: 0, draftWrites: 0, attachmentWrites: 0 };
  return {
    counts,
    read: (key) => Promise.resolve(structuredClone(records.get(key))),
    update: (keys, transform) => {
      counts.workspaceWrites += 1;
      const staged = new Map<string, WorkspaceRecord>();
      for (const key of keys) {
        const record = records.get(key);
        if (record !== undefined) staged.set(key, structuredClone(record));
      }
      transform(staged);
      for (const key of keys) {
        const record = staged.get(key);
        if (record === undefined) records.delete(key);
        else records.set(key, structuredClone(record));
      }
      return Promise.resolve();
    },
    readDraft: (workspaceKey, draftKey) =>
      Promise.resolve(structuredClone(drafts.get(workspaceKey)?.get(draftKey))),
    writeDraft: (workspaceKey, draftKey, value) => {
      counts.draftWrites += 1;
      bucket(drafts, workspaceKey).set(draftKey, structuredClone(value));
      return Promise.resolve();
    },
    deleteDraft: (workspaceKey, draftKey) => {
      drafts.get(workspaceKey)?.delete(draftKey);
      return Promise.resolve();
    },
    remapDrafts: (workspaceKey, mapping) => {
      const map = drafts.get(workspaceKey);
      if (map === undefined) return Promise.resolve();
      for (const [tempId, serverId] of Object.entries(mapping)) {
        if (tempId === serverId || !map.has(tempId)) continue;
        map.set(serverId, map.get(tempId));
        map.delete(tempId);
      }
      return Promise.resolve();
    },
    moveDrafts: (fromKey, toKey) => {
      const source = drafts.get(fromKey);
      if (source === undefined) return Promise.resolve();
      const target = bucket(drafts, toKey);
      for (const [draftKey, value] of source) {
        target.set(draftKey, structuredClone(value));
      }
      drafts.delete(fromKey);
      return Promise.resolve();
    },
    clearWorkspaceDrafts: (workspaceKey) => {
      drafts.delete(workspaceKey);
      return Promise.resolve();
    },
    readAttachment: (workspaceKey, commentId) =>
      Promise.resolve(attachments.get(workspaceKey)?.get(commentId)),
    writeAttachment: (workspaceKey, commentId, base64) => {
      counts.attachmentWrites += 1;
      bucket(attachments, workspaceKey).set(commentId, base64);
      return Promise.resolve();
    },
    deleteAttachments: (workspaceKey, commentIds) => {
      const map = attachments.get(workspaceKey);
      if (map !== undefined) {
        for (const id of commentIds) map.delete(id);
      }
      return Promise.resolve();
    },
    moveAttachments: (fromKey, toKey) => {
      const source = attachments.get(fromKey);
      if (source === undefined) return Promise.resolve();
      const target = bucket(attachments, toKey);
      for (const [commentId, base64] of source) {
        target.set(commentId, base64);
      }
      attachments.delete(fromKey);
      return Promise.resolve();
    },
    clearWorkspaceAttachments: (workspaceKey) => {
      attachments.delete(workspaceKey);
      return Promise.resolve();
    },
  };
}

function snapshot(overrides: Partial<SyncResponse> = {}): SyncResponse {
  return {
    sync_token: "seq:1",
    full_sync: true,
    temp_id_mapping: {},
    sync_status: {},
    tasks: [],
    projects: [
      project({ id: "connected-inbox", name: "Inbox", is_inbox: true }),
    ],
    sections: [],
    labels: [],
    filters: [],
    ...overrides,
  };
}

const AppendCommentSchema = z.object({
  attachment_base64: z.string().optional(),
});

const RequestSchema = z.object({
  sync_token: z.string().optional(),
  commands: z.array(
    z.object({
      uuid: z.string(),
      temp_id: z.string().optional(),
      command: z.object({
        type: z.string(),
        args: z.record(z.string(), z.unknown()),
      }),
    }),
  ),
});

function whoami(scopes: string[]) {
  return Response.json({
    authenticated: true,
    principal: {
      kind: "api_token",
      user_id: "fixture-user",
      actor_kind: "agent",
      actor_name: "fixture",
      scopes,
    },
  });
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.href : input.url;
}

function setup(
  fetchImpl: SyncFetch,
  overrides: {
    pollIntervalMs?: number;
    backoffScheduleMs?: readonly number[];
    isVisible?: () => boolean;
  } = {},
) {
  const storage = memoryWorkspace();
  const stores = { local: memoryStore(), session: memoryStore() };
  const engines: WorkspaceEngine[] = [];
  const createEngine = () => {
    const engine = new WorkspaceEngine({
      storage,
      stores,
      fetchImpl,
      pageOrigin: "https://facet.example",
      lock: (_key, action) => action(),
      ...overrides,
    });
    engines.push(engine);
    return engine;
  };
  return {
    createEngine,
    storage,
    stores,
    cleanup: () => {
      for (const engine of engines) engine.destroy();
    },
  };
}

const fixtureCredentials = { token: "fixture", remember: false };

afterEach(() => {
  vi.useRealTimers();
});

describe("workspace engine storage and transfer", () => {
  test("retains local changes and split drafts across reloads without rewriting workspace record", async () => {
    const { createEngine, storage, cleanup } = setup(() =>
      Promise.reject(new Error("Unexpected server access.")),
    );
    try {
      const before = createEngine();
      await before.initialize();
      await before.startLocal();
      const saved = await before.enqueue(
        {
          type: "TaskAdd",
          args: {
            title: "File the application",
            project_id: LOCAL_INBOX_ID,
            due_date: "2026-11-27",
          },
        },
        { tempId: "local-task" },
      );
      expect(saved.tempId).toBe("local-task");

      const writesBeforeDraft = storage.counts.workspaceWrites;
      await before.saveDraft("local-task", {
        title: "File the signed application",
      });
      expect(storage.counts.workspaceWrites).toBe(writesBeforeDraft);
      expect(storage.counts.draftWrites).toBe(1);

      const after = createEngine();
      await after.initialize();
      expect(after.getSnapshot().profile?.kind).toBe("local");
      expect(after.getSnapshot().data.tasks[0]).toMatchObject({
        title: "File the application",
        project_id: LOCAL_INBOX_ID,
        due_date: "2026-11-27",
      });
      expect(await after.getDraft("local-task")).toEqual({
        title: "File the signed application",
      });
      await after.removeLocalData();
      expect(after.getSnapshot().phase).toBe("setup");
      expect(await storage.readDraft(LOCAL_WORKSPACE_KEY, "local-task")).toBe(
        undefined,
      );
      await expect(createEngine().initialize()).resolves.toBeUndefined();
    } finally {
      cleanup();
    }
  });

  test("refuses attaching local changes to a read-only token", async () => {
    const { createEngine, storage, cleanup } = setup((input) =>
      Promise.resolve(
        requestUrl(input).endsWith("/whoami")
          ? whoami(["read"])
          : Response.json(snapshot()),
      ),
    );
    try {
      const engine = createEngine();
      await engine.startLocal();
      await engine.enqueue({
        type: "TaskAdd",
        args: { title: "Keep the local work", project_id: LOCAL_INBOX_ID },
      });
      await expect(
        engine.connect(fixtureCredentials, { attachLocal: true }),
      ).rejects.toThrow("write access");
      expect(engine.getSnapshot().data.tasks[0]?.title).toBe(
        "Keep the local work",
      );

      await engine.connect(fixtureCredentials);
      await engine.sync();
      expect(engine.getSnapshot().canWrite).toBe(false);
      await expect(
        engine.enqueue({
          type: "TaskAdd",
          args: { title: "Disallowed", project_id: "connected-inbox" },
        }),
      ).rejects.toThrow("read-only");
      const local = await storage.read(LOCAL_WORKSPACE_KEY);
      expect(local?.outbox).toHaveLength(1);
    } finally {
      cleanup();
    }
  });

  test("transfers local work only after verification and replays the same receipt after a lost response", async () => {
    const attempts: string[] = [];
    let dropsResponse = true;
    const fixtureTask = task({
      id: "connected-task",
      title: "Keep the receipt",
      project_id: "connected-inbox",
    });
    const { createEngine, storage, stores, cleanup } = setup((input, init) => {
      if (requestUrl(input).endsWith("/whoami"))
        return Promise.resolve(whoami(["read", "write"]));
      if (typeof init?.body !== "string")
        throw new TypeError("Fixture expected a JSON body.");
      const request = RequestSchema.parse(JSON.parse(init.body));
      const create = request.commands[0];
      if (create === undefined)
        return Promise.resolve(Response.json(snapshot()));
      attempts.push(create.uuid);
      expect(create.command.args["project_id"]).toBe("connected-inbox");
      if (dropsResponse)
        return Promise.reject(new TypeError("Connection dropped."));
      return Promise.resolve(
        Response.json(
          snapshot({
            full_sync: false,
            sync_token: "seq:2",
            tasks: [fixtureTask],
            temp_id_mapping: { "local-task": "connected-task" },
            sync_status: { [create.uuid]: "ok" },
          }),
        ),
      );
    });
    try {
      const engine = createEngine();
      await engine.startLocal();
      const { uuid } = await engine.enqueue(
        {
          type: "TaskAdd",
          args: { title: fixtureTask.title, project_id: LOCAL_INBOX_ID },
        },
        { tempId: "local-task" },
      );
      await engine.saveDraft("local-task", { description: "Unsaved note" });
      await engine.connect(fixtureCredentials, { attachLocal: true });
      await engine.sync();
      expect(engine.getSnapshot().syncStatus).toBe("offline");
      expect(engine.getSnapshot().pendingCount).toBe(1);
      expect(await storage.read(LOCAL_WORKSPACE_KEY)).toBeUndefined();

      dropsResponse = false;
      await engine.sync();
      expect(attempts.length).toBeGreaterThan(1);
      expect(new Set(attempts)).toEqual(new Set([uuid]));
      expect(engine.getSnapshot().pendingCount).toBe(0);
      expect(engine.getSnapshot().tempIdMapping["local-task"]).toBe(
        "connected-task",
      );
      expect(engine.getSnapshot().data.tasks).toEqual([fixtureTask]);
      expect(await engine.getDraft("connected-task")).toEqual({
        description: "Unsaved note",
      });

      engine.signOut();
      expect(engine.getSnapshot().data.tasks).toEqual([]);
      expect(await createEngine().initialize()).toBeUndefined();
      expect(stores.session.getItem("tasknotes.web.session.tab")).toBeNull();
    } finally {
      cleanup();
    }
  });
});

describe("workspace engine attachments and migration", () => {
  test("offloads attachment base64 out of workspace record, serves offline, hydrates on sync, and cleans up", async () => {
    let uploadedBase64: string | undefined;
    const { createEngine, storage, cleanup } = setup((input, init) => {
      if (requestUrl(input).endsWith("/whoami"))
        return Promise.resolve(whoami(["read", "write"]));
      const body = init?.body;
      const request = RequestSchema.parse(
        JSON.parse(typeof body === "string" ? body : "{}"),
      );
      if (request.commands.length === 0) {
        return Promise.resolve(Response.json(snapshot()));
      }
      const status: Record<string, string> = {};
      for (const item of request.commands) {
        status[item.uuid] = "ok";
        if (item.command.type === "TaskUpdate") {
          const parsed = AppendCommentSchema.safeParse(
            item.command.args["append_comment"],
          );
          if (parsed.success) uploadedBase64 = parsed.data.attachment_base64;
        }
      }
      return Promise.resolve(
        Response.json(
          snapshot({
            full_sync: false,
            sync_token: "seq:2",
            sync_status: status,
            temp_id_mapping: { "local-task": "srv-task" },
          }),
        ),
      );
    });
    try {
      const engine = createEngine();
      await engine.startLocal();
      await engine.enqueue(
        {
          type: "TaskAdd",
          args: { title: "Attach the note", project_id: LOCAL_INBOX_ID },
        },
        { tempId: "local-task" },
      );
      const update: QueuedCommand["command"] = {
        type: "TaskUpdate",
        args: {
          id: "local-task",
          append_comment: {
            comment: {
              id: "fixture-note",
              body: "",
              created_at: "2026-11-27T00:00:00.000Z",
              file_name: "note.txt",
            },
            attachment_base64: "SGVsbG8=",
          },
        },
      };
      await engine.enqueue(update);
      const localRecord = await storage.read(LOCAL_WORKSPACE_KEY);
      const updateEntry = localRecord?.outbox[1];
      expect(updateEntry?.attachmentCommentId).toBe("fixture-note");
      if (updateEntry?.queued.command.type === "TaskUpdate") {
        expect(
          updateEntry.queued.command.args.append_comment?.attachment_base64,
        ).toBeUndefined();
      }
      const attachment = await engine.attachment("local-task", "fixture-note");
      expect(await attachment.text()).toBe("Hello");

      await engine.connect(fixtureCredentials, { attachLocal: true });
      await engine.sync();
      expect(uploadedBase64).toBe("SGVsbG8=");
      const connectedKey = engine.getSnapshot().profile?.key ?? "";
      expect(
        await storage.readAttachment(connectedKey, "fixture-note"),
      ).toBeUndefined();
    } finally {
      cleanup();
    }
  });

  test("migrates v1 inline drafts and attachment payloads to v2 split rows", () => {
    const base = createWorkspace(true, "2026-12-05T00:00:00.000Z");
    const legacyRecord: WorkspaceRecord = {
      ...base,
      drafts: { "tmp-1": { title: "Unsaved title" } },
      outbox: [
        newEntry(
          {
            command: {
              type: "TaskUpdate",
              args: {
                id: "tmp-1",
                append_comment: {
                  comment: {
                    id: "c-1",
                    body: "Attached",
                    created_at: "2026-12-05T00:00:00.000Z",
                    file_name: "spec.txt",
                  },
                  attachment_base64: "SGVsbG8=",
                },
              },
            },
          },
          "2026-12-05T00:00:00.000Z",
        ),
      ],
    };

    const migrated = migrateWorkspaceRecordV1ToV2("local", legacyRecord);
    expect(migrated).not.toBeNull();
    expect(migrated?.changed).toBe(true);
    expect(migrated?.record.drafts).toEqual({});
    expect(migrated?.drafts).toEqual([
      {
        workspaceKey: "local",
        draftKey: "tmp-1",
        value: { title: "Unsaved title" },
      },
    ]);
    expect(migrated?.attachments).toEqual([
      { workspaceKey: "local", commentId: "c-1", base64: "SGVsbG8=" },
    ]);
    const outboxEntry = migrated?.record.outbox[0];
    expect(outboxEntry?.attachmentCommentId).toBe("c-1");
    expect(outboxEntry?.attachmentEncodedBytes).toBe(8);
    if (outboxEntry?.queued.command.type === "TaskUpdate") {
      expect(
        outboxEntry.queued.command.args.append_comment?.attachment_base64,
      ).toBeUndefined();
    }
  });
});

describe("workspace engine freshness, backoff, and whoami", () => {
  test("drops per-sync /whoami and re-verifies only on connect, startup, or HTTP 401", async () => {
    let whoamiCalls = 0;
    let syncCalls = 0;
    let failSyncWith401 = false;
    let rejectWhoami = false;

    const { createEngine, cleanup } = setup((input) => {
      if (requestUrl(input).endsWith("/whoami")) {
        whoamiCalls += 1;
        if (rejectWhoami) {
          return Promise.resolve(new Response(null, { status: 401 }));
        }
        return Promise.resolve(whoami(["read", "write"]));
      }
      syncCalls += 1;
      if (failSyncWith401) {
        return Promise.resolve(new Response(null, { status: 401 }));
      }
      return Promise.resolve(
        Response.json(
          snapshot({
            full_sync: syncCalls === 1,
            sync_token: `seq:${syncCalls.toString()}`,
          }),
        ),
      );
    });

    try {
      const engine = createEngine();
      await engine.connect(fixtureCredentials);
      await engine.sync();
      await engine.sync();
      await engine.sync();
      expect(whoamiCalls).toBe(1);
      expect(syncCalls).toBeGreaterThanOrEqual(4);

      const reloaded = createEngine();
      await reloaded.initialize();
      await reloaded.sync();
      await reloaded.sync();
      expect(whoamiCalls).toBe(2);

      failSyncWith401 = true;
      rejectWhoami = true;
      await reloaded.sync();
      expect(whoamiCalls).toBe(3);
      expect(reloaded.getSnapshot().phase).toBe("setup");
    } finally {
      cleanup();
    }
  });

  test("polls every 45s only while visible and connected, and cleans up on destroy", async () => {
    vi.useFakeTimers();
    let visible = true;
    let syncCalls = 0;

    const { createEngine, cleanup } = setup(
      (input) => {
        if (requestUrl(input).endsWith("/whoami")) {
          return Promise.resolve(whoami(["read", "write"]));
        }
        syncCalls += 1;
        return Promise.resolve(
          Response.json(
            snapshot({
              full_sync: syncCalls === 1,
              sync_token: `seq:${syncCalls.toString()}`,
            }),
          ),
        );
      },
      { pollIntervalMs: 45_000, isVisible: () => visible },
    );

    try {
      const engine = createEngine();
      await engine.connect(fixtureCredentials);
      await engine.sync();
      const baseline = syncCalls;

      await vi.advanceTimersByTimeAsync(45_000);
      expect(syncCalls).toBe(baseline + 1);
      await vi.advanceTimersByTimeAsync(45_000);
      expect(syncCalls).toBe(baseline + 2);

      visible = false;
      const beforeHidden = syncCalls;
      await vi.advanceTimersByTimeAsync(135_000);
      expect(syncCalls).toBe(beforeHidden);

      visible = true;
      await vi.advanceTimersByTimeAsync(45_000);
      expect(syncCalls).toBe(beforeHidden + 1);

      engine.destroy();
      const afterDestroy = syncCalls;
      await vi.advanceTimersByTimeAsync(180_000);
      expect(syncCalls).toBe(afterDestroy);
    } finally {
      cleanup();
    }
  });

  test("retries transient 5xx/network errors with bounded backoff, resets on success/mutation, and skips 403", async () => {
    vi.useFakeTimers();
    let mode: "ok" | "503" | "network" | "403" = "ok";
    const syncTimestamps: number[] = [];

    const { createEngine, cleanup } = setup(
      (input) => {
        if (requestUrl(input).endsWith("/whoami")) {
          return Promise.resolve(whoami(["read", "write"]));
        }
        syncTimestamps.push(Date.now());
        if (mode === "503") {
          return Promise.resolve(new Response(null, { status: 503 }));
        }
        if (mode === "network") {
          return Promise.reject(new TypeError("Failed to fetch"));
        }
        if (mode === "403") {
          return Promise.resolve(new Response(null, { status: 403 }));
        }
        return Promise.resolve(
          Response.json(
            snapshot({
              full_sync: syncTimestamps.length === 1,
              sync_token: `seq:${syncTimestamps.length.toString()}`,
            }),
          ),
        );
      },
      {
        backoffScheduleMs: [2000, 4000, 8000, 16_000, 30_000],
        isVisible: () => false,
      },
    );

    try {
      const engine = createEngine();
      await engine.connect(fixtureCredentials);
      await engine.sync();

      syncTimestamps.length = 0;
      mode = "503";
      await engine.sync();
      expect(syncTimestamps).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(1999);
      expect(syncTimestamps).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(syncTimestamps).toHaveLength(2);

      await vi.advanceTimersByTimeAsync(4000);
      expect(syncTimestamps).toHaveLength(3);
      await vi.advanceTimersByTimeAsync(8000);
      expect(syncTimestamps).toHaveLength(4);
      await vi.advanceTimersByTimeAsync(16_000);
      expect(syncTimestamps).toHaveLength(5);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(syncTimestamps).toHaveLength(6);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(syncTimestamps).toHaveLength(7);

      mode = "ok";
      await vi.advanceTimersByTimeAsync(30_000);
      expect(syncTimestamps).toHaveLength(8);
      expect(engine.getSnapshot().syncStatus).toBe("synced");

      syncTimestamps.length = 0;
      mode = "network";
      await engine.sync();
      expect(syncTimestamps).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(2000);
      expect(syncTimestamps).toHaveLength(2);

      await engine.enqueue({
        type: "TaskAdd",
        args: { title: "Urgent", project_id: "connected-inbox" },
      });
      await vi.advanceTimersByTimeAsync(0);
      const afterMutation = syncTimestamps.length;
      await vi.advanceTimersByTimeAsync(2000);
      expect(syncTimestamps.length).toBe(afterMutation + 1);

      mode = "403";
      await engine.sync();
      const countAfter403 = syncTimestamps.length;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(syncTimestamps.length).toBe(countAfter403);
      expect(engine.getSnapshot().syncStatus).toBe("error");
    } finally {
      cleanup();
    }
  });
});

describe("workspace engine voice notes", () => {
  test("merges voice note mutations, promotions, and deletions into storage immediately", async () => {
    const initialNote = voiceNote({
      id: "vn-1",
      title: "Initial note",
      suggested_tasks: [
        {
          id: "st-1",
          title: "Book dentist",
          description: "Call clinic tomorrow",
          dismissed: false,
        },
      ],
    });
    const promotedTask = task({
      id: "task-promoted",
      title: "Book dentist",
      project_id: "connected-inbox",
    });
    const promotedNote = voiceNote({
      ...initialNote,
      suggested_tasks: [
        {
          id: "st-1",
          title: "Book dentist",
          description: "Call clinic tomorrow",
          created_task_id: promotedTask.id,
          dismissed: false,
        },
      ],
    });

    const { createEngine } = setup((input, init) => {
      const url = requestUrl(input);
      if (url.endsWith("/whoami"))
        return Promise.resolve(whoami(["read", "write"]));
      if (url.endsWith("/sync"))
        return Promise.resolve(
          Response.json(snapshot({ voice_notes: [initialNote] })),
        );
      if (url.endsWith("/voice-notes/vn-1/suggested-tasks/st-1/promote")) {
        expect(init?.method).toBe("POST");
        return Promise.resolve(
          Response.json({ task: promotedTask, voice_note: promotedNote }),
        );
      }
      if (url.endsWith("/voice-notes/vn-1") && init?.method === "PATCH") {
        return Promise.resolve(
          Response.json({ ...promotedNote, title: "Dentist follow-up" }),
        );
      }
      if (url.endsWith("/voice-notes/vn-1") && init?.method === "DELETE") {
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      if (url.endsWith("/voice-notes/vn-1/audio")) {
        return Promise.resolve(
          new Response(new Uint8Array([1, 2, 3, 4]), {
            status: 200,
            headers: { "content-type": "audio/wav" },
          }),
        );
      }
      throw new Error(`Unexpected request: ${url}`);
    });

    const engine = createEngine();
    await engine.connect(fixtureCredentials);
    await engine.syncNow();
    expect(engine.getSnapshot().data.voiceNotes).toHaveLength(1);

    let notifications = 0;
    const unsubscribe = engine.subscribe(() => {
      notifications += 1;
    });

    const audio = await engine.voiceNotes.audio("vn-1");
    expect(audio.size).toBe(4);

    await engine.voiceNotes.promoteTask("vn-1", "st-1");
    expect(engine.getSnapshot().data.tasks.map((item) => item.id)).toContain(
      "task-promoted",
    );
    expect(
      engine.getSnapshot().data.voiceNotes[0]?.suggested_tasks[0]
        ?.created_task_id,
    ).toBe("task-promoted");
    expect(notifications).toBeGreaterThan(0);

    await engine.voiceNotes.update("vn-1", { title: "Dentist follow-up" });
    expect(engine.getSnapshot().data.voiceNotes[0]?.title).toBe(
      "Dentist follow-up",
    );

    await engine.voiceNotes.remove("vn-1");
    expect(engine.getSnapshot().data.voiceNotes[0]?.is_deleted).toBe(true);
    unsubscribe();
  });
});
