import type { SyncResponse } from "@shepherdjerred/facet-protocol";
import { describe, expect, test } from "vitest";
import { project } from "#workspace/fixtures.ts";
import { LOCAL_INBOX_ID } from "./local-projection.ts";
import { loadSession } from "./session.ts";
import { memoryStore } from "./session-test-store.ts";
import type { SyncFetch } from "./sync.ts";
import { establishConnection } from "./workspace-connect.ts";
import {
  createWorkspace,
  LOCAL_WORKSPACE_KEY,
  stripEntryAttachment,
  type WorkspaceStorage,
} from "./workspace-storage.ts";
import { appendEntries, newEntry } from "./workspace-sync.ts";
import { memoryWorkspace } from "./workspace-test-storage.ts";

type FaultHooks = {
  failDeleteAttachments?: () => boolean;
  failMoveDrafts?: () => boolean;
  failMoveAttachments?: () => boolean;
};

function createFaultyStorage(faults: FaultHooks = {}): WorkspaceStorage {
  const base = memoryWorkspace();
  return {
    ...base,
    deleteAttachments: (workspaceKey, commentIds) =>
      faults.failDeleteAttachments?.() === true
        ? Promise.reject(new Error("Attachment delete transaction failed."))
        : base.deleteAttachments(workspaceKey, commentIds),
    moveDrafts: (fromKey, toKey) =>
      faults.failMoveDrafts?.() === true
        ? Promise.reject(new Error("Draft move transaction failed."))
        : base.moveDrafts(fromKey, toKey),
    moveAttachments: (fromKey, toKey) =>
      faults.failMoveAttachments?.() === true
        ? Promise.reject(new Error("Attachment move transaction failed."))
        : base.moveAttachments(fromKey, toKey),
  };
}

const syncBody: SyncResponse = {
  sync_token: "seq:1",
  full_sync: true,
  temp_id_mapping: {},
  sync_status: {},
  tasks: [],
  projects: [project({ id: "connected-inbox", name: "Inbox", is_inbox: true })],
  sections: [],
  labels: [],
  filters: [],
};

const fetchFixture: SyncFetch = (input) => {
  const url =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url;
  if (url.endsWith("/whoami")) {
    return Promise.resolve(
      Response.json({
        authenticated: true,
        principal: {
          kind: "api_token",
          user_id: "fixture-user",
          actor_kind: "agent",
          actor_name: "fixture",
          scopes: ["read", "write"],
        },
      }),
    );
  }
  return Promise.resolve(Response.json(syncBody));
};

function commentEntry(input: {
  taskId: string;
  commentId: string;
  fileName: string;
  base64: string;
  now: string;
}) {
  return stripEntryAttachment(
    newEntry(
      {
        command: {
          type: "TaskUpdate",
          args: {
            id: input.taskId,
            append_comment: {
              comment: {
                id: input.commentId,
                body: `Attachment ${input.commentId}`,
                created_at: input.now,
                file_name: input.fileName,
              },
              attachment_base64: input.base64,
            },
          },
        },
      },
      input.now,
    ),
  ).entry;
}

async function seedLocalWorkspace(storage: WorkspaceStorage): Promise<void> {
  const now = "2026-12-15T00:00:00.000Z";
  await storage.update([LOCAL_WORKSPACE_KEY], (records) => {
    records.set(
      LOCAL_WORKSPACE_KEY,
      appendEntries(createWorkspace(true, now), [
        newEntry(
          {
            command: {
              type: "TaskAdd",
              args: { title: "Keep task", project_id: LOCAL_INBOX_ID },
            },
            tempId: "local-keep",
          },
          now,
        ),
        commentEntry({
          taskId: "local-keep",
          commentId: "comment-keep",
          fileName: "keep.txt",
          base64: "a2VlcA==",
          now,
        }),
        newEntry(
          {
            command: {
              type: "TaskAdd",
              args: { title: "Drop task", project_id: LOCAL_INBOX_ID },
            },
            tempId: "local-drop",
          },
          now,
        ),
        commentEntry({
          taskId: "local-drop",
          commentId: "comment-drop",
          fileName: "drop.txt",
          base64: "ZHJvcA==",
          now,
        }),
        newEntry(
          { command: { type: "TaskDelete", args: { id: "local-drop" } } },
          now,
        ),
      ]),
    );
  });
  await storage.writeDraft(LOCAL_WORKSPACE_KEY, "local-keep", {
    title: "Keep task draft",
  });
  await storage.writeAttachment(
    LOCAL_WORKSPACE_KEY,
    "comment-keep",
    "a2VlcA==",
  );
  await storage.writeAttachment(
    LOCAL_WORKSPACE_KEY,
    "comment-drop",
    "ZHJvcA==",
  );
}

function connectOnce(
  storage: WorkspaceStorage,
  stores: {
    local: ReturnType<typeof memoryStore>;
    session: ReturnType<typeof memoryStore>;
  },
) {
  return establishConnection({ token: "fixture", remember: false }, true, {
    storage,
    stores,
    pageOrigin: "https://facet.example",
    fetchImpl: fetchFixture,
    lock: (_key, action) => action(),
    signal: new AbortController().signal,
  });
}

async function expectConnectedMigration(
  storage: WorkspaceStorage,
  connectedKey: string,
): Promise<void> {
  expect(await storage.read(LOCAL_WORKSPACE_KEY)).toBeUndefined();
  expect(await storage.readDraft(LOCAL_WORKSPACE_KEY, "local-keep")).toBe(
    undefined,
  );
  expect(await storage.readDraft(connectedKey, "local-keep")).toEqual({
    title: "Keep task draft",
  });
  expect(
    await storage.readAttachment(LOCAL_WORKSPACE_KEY, "comment-keep"),
  ).toBeUndefined();
  expect(
    await storage.readAttachment(LOCAL_WORKSPACE_KEY, "comment-drop"),
  ).toBeUndefined();
  expect(await storage.readAttachment(connectedKey, "comment-keep")).toBe(
    "a2VlcA==",
  );
  expect(
    await storage.readAttachment(connectedKey, "comment-drop"),
  ).toBeUndefined();
  const connected = await storage.read(connectedKey);
  expect(connected?.outbox).toHaveLength(2);
}

describe("establishConnection local attach retry safety", () => {
  test("retries cleanly after a failed attachment delete without stranding local drafts or attachments", async () => {
    let failDelete = true;
    const storage = createFaultyStorage({
      failDeleteAttachments: () => failDelete,
    });
    const stores = { local: memoryStore(), session: memoryStore() };
    await seedLocalWorkspace(storage);

    await expect(connectOnce(storage, stores)).rejects.toThrow(
      "Attachment delete transaction failed.",
    );
    expect(loadSession(stores)).toBeNull();
    expect(await storage.read(LOCAL_WORKSPACE_KEY)).toBeDefined();

    failDelete = false;
    const { key } = await connectOnce(storage, stores);
    await expectConnectedMigration(storage, key);
  });

  test("retries cleanly after a failed draft or attachment move without stranding or duplicating entries", async () => {
    let failMoveDrafts = true;
    let failMoveAttachments = true;
    const storage = createFaultyStorage({
      failMoveDrafts: () => failMoveDrafts,
      failMoveAttachments: () => failMoveAttachments,
    });
    const stores = { local: memoryStore(), session: memoryStore() };
    await seedLocalWorkspace(storage);

    await expect(connectOnce(storage, stores)).rejects.toThrow(
      "Draft move transaction failed.",
    );
    expect(loadSession(stores)).toBeNull();
    expect(await storage.read(LOCAL_WORKSPACE_KEY)).toBeDefined();

    failMoveDrafts = false;
    await expect(connectOnce(storage, stores)).rejects.toThrow(
      "Attachment move transaction failed.",
    );
    expect(loadSession(stores)).toBeNull();
    expect(await storage.read(LOCAL_WORKSPACE_KEY)).toBeDefined();

    failMoveAttachments = false;
    const { key } = await connectOnce(storage, stores);
    await expectConnectedMigration(storage, key);
  });

  test("migrates orphaned local drafts and attachments even if the local workspace record is already absent", async () => {
    const storage = createFaultyStorage();
    const stores = { local: memoryStore(), session: memoryStore() };
    await storage.writeDraft(LOCAL_WORKSPACE_KEY, "orphan-draft", {
      title: "Orphaned",
    });
    await storage.writeAttachment(
      LOCAL_WORKSPACE_KEY,
      "orphan-comment",
      "b3JwaGFu",
    );

    const { key } = await connectOnce(storage, stores);

    expect(await storage.readDraft(LOCAL_WORKSPACE_KEY, "orphan-draft")).toBe(
      undefined,
    );
    expect(await storage.readDraft(key, "orphan-draft")).toEqual({
      title: "Orphaned",
    });
    expect(
      await storage.readAttachment(LOCAL_WORKSPACE_KEY, "orphan-comment"),
    ).toBeUndefined();
    expect(await storage.readAttachment(key, "orphan-comment")).toBe(
      "b3JwaGFu",
    );
  });
});
