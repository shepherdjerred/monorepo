import {
  Priority,
  VoiceNoteStatus,
  type SyncResponse,
} from "@shepherdjerred/facet-protocol";
import { describe, expect, expectTypeOf, test } from "vitest";
import type { z } from "zod";
import { task, voiceNote } from "#workspace/fixtures.ts";
import { applyLocal } from "./local-projection.ts";
import { SyncResponseSchema } from "./sync-response.ts";
import {
  commandFailure,
  emptyWorkspace,
  mergeSync,
  postSync,
  queuedCommand,
  taskAddCommand,
  taskCompleteCommand,
  taskDeleteCommand,
  taskRescheduleCommand,
  taskUpdateCommand,
} from "./sync.ts";
import {
  createWorkspace,
  parseStoredWorkspaceRecord,
} from "./workspace-storage.ts";

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.toString() : input.url;
}

function response(overrides: Partial<SyncResponse>): SyncResponse {
  return {
    sync_token: "seq:1",
    full_sync: false,
    temp_id_mapping: {},
    sync_status: {},
    tasks: [],
    projects: [],
    sections: [],
    labels: [],
    filters: [],
    ...overrides,
  };
}

describe("sync", () => {
  test("builds task commands", () => {
    expect(
      taskAddCommand(
        { title: "Milk", project_id: "", priority: Priority.P2 },
        { uuid: "uuid-1", tempId: "temp-1" },
      ),
    ).toEqual({
      uuid: "uuid-1",
      temp_id: "temp-1",
      command: {
        type: "TaskAdd",
        args: { title: "Milk", project_id: "", priority: "P2" },
      },
    });
    expect(
      taskRescheduleCommand([{ id: "task-1", due_date: "2026-11-26" }], {
        uuid: "uuid-2",
      }).command,
    ).toEqual({
      type: "TaskReschedule",
      args: { tasks: [{ id: "task-1", due_date: "2026-11-26" }] },
    });
  });

  test("merges a tombstone into the existing snapshot", () => {
    const current = {
      ...emptyWorkspace(),
      syncToken: "seq:1",
      tasks: [
        task({ id: "keep", title: "Keep" }),
        task({ id: "gone", title: "Gone" }),
      ],
    };
    const merged = mergeSync(
      current,
      response({
        sync_token: "seq:2",
        tasks: [task({ id: "gone", title: "Gone", is_deleted: true })],
      }),
    );
    expect(merged.syncToken).toBe("seq:2");
    expect(merged.tasks.find((item) => item.id === "keep")?.title).toBe("Keep");
    expect(merged.tasks.find((item) => item.id === "gone")?.is_deleted).toBe(
      true,
    );
  });

  test("replaces the snapshot on a full sync", () => {
    const merged = mergeSync(
      {
        ...emptyWorkspace(),
        tasks: [task({ id: "old", title: "Old" })],
      },
      response({
        full_sync: true,
        tasks: [task({ id: "new", title: "New" })],
      }),
    );
    expect(merged.tasks.map((item) => item.id)).toEqual(["new"]);
  });

  test("reports the first failed command", () => {
    expect(
      commandFailure(
        response({ sync_status: { "cmd-1": "ok", "cmd-2": "error: missing" } }),
      ),
    ).toBe("error: missing");
  });

  test("applies a local add, complete, and delete", () => {
    const added = applyLocal(
      emptyWorkspace(),
      taskAddCommand(
        { title: "Milk", project_id: "inbox" },
        { uuid: "uuid-1", tempId: "temp-1" },
      ),
      "2026-11-25T00:00:00.000Z",
    );
    expect(added.tasks[0]?.id).toBe("temp-1");
    const completed = applyLocal(
      added,
      taskCompleteCommand({ id: "temp-1" }, { uuid: "uuid-2" }),
      "2026-11-25T01:00:00.000Z",
    );
    expect(completed.tasks[0]?.completed).toBe(true);
    const deleted = applyLocal(
      completed,
      taskDeleteCommand({ id: "temp-1" }, { uuid: "uuid-3" }),
      "2026-11-25T02:00:00.000Z",
    );
    expect(deleted.tasks[0]?.is_deleted).toBe(true);
  });

  test("clears a due date locally", () => {
    const updated = applyLocal(
      {
        ...emptyWorkspace(),
        tasks: [task({ id: "a", title: "A", due_date: "2026-11-25" })],
      },
      taskUpdateCommand(
        { id: "a", due_date: "", due_datetime: "", due_string: "" },
        { uuid: "uuid-1" },
      ),
      "2026-11-25T00:00:00.000Z",
    );
    expect(updated.tasks[0]?.due_date).toBeUndefined();
  });

  test("advances a recurring task while offline", () => {
    const original = task({
      id: "repeating",
      title: "Review the schedule",
      due_date: "2026-03-07",
      due_datetime: "2026-03-07T10:30:00.000Z",
      due_timezone: "America/Los_Angeles",
      is_recurring: true,
      recurrence_rule: "FREQ=DAILY;COUNT=3",
    });
    const at = "2026-03-07T10:30:00.000Z";
    const updated = applyLocal(
      { ...emptyWorkspace(), tasks: [original] },
      taskCompleteCommand(
        { id: original.id, completed_at: at },
        { uuid: "completion" },
      ),
      at,
    );
    expect(updated.tasks[0]).toMatchObject({
      id: original.id,
      due_date: "2026-03-08",
      due_datetime: "2026-03-08T10:30:00.000Z",
      recurrence_rule: "FREQ=DAILY;COUNT=2",
      completed: false,
    });
  });

  test("sends the bearer token only when one was entered", async () => {
    const calls: { url: string; headers: Headers }[] = [];
    const fetchImpl = (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: requestUrl(input),
        headers: new Headers(init?.headers),
      });
      return Promise.resolve(
        Response.json(response({ full_sync: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    };
    await postSync({
      endpoint: "/api/v1/sync",
      token: "",
      commands: [],
      fetchImpl,
    });
    await postSync({
      endpoint: "https://tasks.example/api/v1/sync",
      token: "fct_secret",
      syncToken: "seq:4",
      commands: [],
      fetchImpl,
    });
    expect(calls[0]?.headers.has("authorization")).toBe(false);
    expect(calls[1]?.headers.get("authorization")).toBe("Bearer fct_secret");
    expect(calls[1]?.url).toBe("https://tasks.example/api/v1/sync");
  });
});

describe("voice notes sync", () => {
  test("merges voice_notes on full and incremental sync including tombstones", () => {
    const initial = mergeSync(
      emptyWorkspace(),
      response({
        full_sync: true,
        sync_token: "seq:1",
        voice_notes: [
          voiceNote({ id: "vn-1", title: "Morning walk" }),
          voiceNote({ id: "vn-2", title: "Grocery list" }),
        ],
      }),
    );
    expect(initial.voiceNotes.map((item) => item.id)).toEqual(["vn-1", "vn-2"]);

    const untouched = mergeSync(
      initial,
      response({ full_sync: false, sync_token: "seq:2" }),
    );
    expect(untouched.voiceNotes.map((item) => item.id)).toEqual([
      "vn-1",
      "vn-2",
    ]);

    const updated = mergeSync(
      untouched,
      response({
        full_sync: false,
        sync_token: "seq:3",
        voice_notes: [
          voiceNote({
            id: "vn-1",
            title: "Morning walk (edited)",
            status: VoiceNoteStatus.Ready,
          }),
          voiceNote({ id: "vn-2", is_deleted: true }),
          voiceNote({
            id: "vn-3",
            title: "",
            status: VoiceNoteStatus.Processing,
          }),
        ],
      }),
    );
    expect(updated.voiceNotes.find((item) => item.id === "vn-1")?.title).toBe(
      "Morning walk (edited)",
    );
    expect(
      updated.voiceNotes.find((item) => item.id === "vn-2")?.is_deleted,
    ).toBe(true);
    expect(updated.voiceNotes.find((item) => item.id === "vn-3")?.status).toBe(
      VoiceNoteStatus.Processing,
    );

    const preserved = mergeSync(
      updated,
      response({ full_sync: true, sync_token: "seq:4" }),
    );
    expect(preserved.voiceNotes).toEqual(updated.voiceNotes);

    const replaced = mergeSync(
      updated,
      response({ full_sync: true, sync_token: "seq:5", voice_notes: [] }),
    );
    expect(replaced.voiceNotes).toEqual([]);
  });

  test("hydrates legacy stored workspace records without voiceNotes", () => {
    const fresh = createWorkspace(true);
    const { voiceNotes: _baseNotes, ...legacyBase } = fresh.base;
    const { voiceNotes: _dataNotes, ...legacyData } = fresh.data;
    const hydrated = parseStoredWorkspaceRecord({
      ...fresh,
      base: legacyBase,
      data: legacyData,
    });
    expect(hydrated?.base.voiceNotes).toEqual([]);
    expect(hydrated?.data.voiceNotes).toEqual([]);
  });

  test("applies local VoiceNoteUpdate and VoiceNoteDelete commands", () => {
    const start = {
      ...emptyWorkspace(),
      voiceNotes: [voiceNote({ id: "vn-1", title: "Original" })],
    };
    const renamed = applyLocal(
      start,
      queuedCommand(
        {
          type: "VoiceNoteUpdate",
          args: { id: "vn-1", title: "Renamed", is_archived: true },
        },
        { uuid: "u-1" },
      ),
      "2026-11-26T00:00:00.000Z",
    );
    expect(renamed.voiceNotes[0]).toMatchObject({
      title: "Renamed",
      is_archived: true,
    });
    const deleted = applyLocal(
      renamed,
      queuedCommand(
        { type: "VoiceNoteDelete", args: { id: "vn-1" } },
        { uuid: "u-2" },
      ),
      "2026-11-26T00:01:00.000Z",
    );
    expect(deleted.voiceNotes[0]?.is_deleted).toBe(true);
  });
});

describe("sync protocol parity", () => {
  test("matches the generated SyncResponse protocol type and ignores legacy reminders", () => {
    expectTypeOf<
      z.output<typeof SyncResponseSchema>
    >().branded.toEqualTypeOf<SyncResponse>();

    const parsed = SyncResponseSchema.parse({
      ...response({ full_sync: true }),
      reminders: [{ id: "legacy-reminder" }],
    });
    expect("reminders" in parsed).toBe(false);

    const record = createWorkspace(true, "2026-12-05T00:00:00.000Z");
    const legacyRecord = {
      ...record,
      base: { ...record.base, reminders: [{ id: "old-1" }] },
      data: { ...record.data, reminders: [{ id: "old-1" }] },
      outbox: [
        {
          queued: {
            uuid: "legacy-rem",
            command: { type: "ReminderAdd", args: { task_id: "t-1" } },
          },
          createdAt: "2026-12-05T00:00:00.000Z",
        },
        {
          queued: taskAddCommand(
            { title: "Keep me", project_id: "local-inbox" },
            { uuid: "keep-1", tempId: "tmp-1" },
          ),
          createdAt: "2026-12-05T00:00:00.000Z",
        },
      ],
    };
    const migrated = parseStoredWorkspaceRecord(legacyRecord);
    expect(migrated).toBeDefined();
    expect(migrated !== undefined && "reminders" in migrated.base).toBe(false);
    expect(migrated !== undefined && "reminders" in migrated.data).toBe(false);
    expect(migrated?.outbox.map((entry) => entry.queued.uuid)).toEqual([
      "keep-1",
    ]);
  });
});
