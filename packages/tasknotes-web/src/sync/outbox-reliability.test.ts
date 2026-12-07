import { Priority } from "@shepherdjerred/facet-protocol";
import { describe, expect, test } from "vitest";
import { LOCAL_INBOX_ID } from "./local-projection.ts";
import { createWorkspace, type WorkspaceRecord } from "./workspace-storage.ts";
import { compactLocalOutbox } from "./outbox-compaction.ts";
import {
  cleanRejectionError,
  describeRejectedChanges,
  discardOutboxDraftWithAttachments,
  retryOutboxDraft,
} from "./rejected-changes.ts";
import { newEntry } from "./workspace-sync.ts";

describe("local outbox compaction", () => {
  test("folds TaskAdd + TaskUpdate + TaskReorder chains and eliminates dead TaskAdd + TaskDelete chains", () => {
    const now = "2026-12-07T00:00:00.000Z";
    const entries = [
      newEntry(
        {
          tempId: "tmp-keep",
          command: {
            type: "TaskAdd",
            args: {
              title: "Draft title",
              project_id: LOCAL_INBOX_ID,
              due_date: "2026-12-10",
            },
          },
        },
        now,
      ),
      newEntry(
        {
          command: {
            type: "TaskUpdate",
            args: {
              id: "tmp-keep",
              title: "Final title",
              priority: Priority.P1,
              due_date: "",
              description: "Merged notes",
            },
          },
        },
        now,
      ),
      newEntry(
        {
          command: {
            type: "TaskReorder",
            args: { id: "tmp-keep", child_order: 3 },
          },
        },
        now,
      ),
      newEntry(
        {
          tempId: "tmp-dead",
          command: {
            type: "TaskAdd",
            args: { title: "Scratch task", project_id: LOCAL_INBOX_ID },
          },
        },
        now,
      ),
      {
        ...newEntry(
          {
            command: {
              type: "TaskUpdate",
              args: {
                id: "tmp-dead",
                append_comment: {
                  comment: {
                    id: "dead-attachment",
                    body: "",
                    created_at: now,
                    file_name: "temp.txt",
                  },
                },
              },
            },
          },
          now,
        ),
        attachmentCommentId: "dead-attachment",
      },
      newEntry(
        { command: { type: "TaskDelete", args: { id: "tmp-dead" } } },
        now,
      ),
    ];

    const compacted = compactLocalOutbox(entries);
    expect(compacted.droppedAttachmentCommentIds).toEqual(["dead-attachment"]);
    expect(compacted.entries).toHaveLength(1);
    const only = compacted.entries[0];
    expect(only?.queued.temp_id).toBe("tmp-keep");
    expect(only?.queued.command).toEqual({
      type: "TaskAdd",
      args: {
        title: "Final title",
        project_id: LOCAL_INBOX_ID,
        priority: Priority.P1,
        description: "Merged notes",
        child_order: 3,
      },
    });
  });

  test("preserves causal ordering when a TaskUpdate references a ProjectAdd created after TaskAdd", () => {
    const now = "2026-12-07T00:00:00.000Z";
    const entries = [
      newEntry(
        {
          tempId: "tmp-task",
          command: {
            type: "TaskAdd",
            args: { title: "Task", project_id: LOCAL_INBOX_ID },
          },
        },
        now,
      ),
      newEntry(
        {
          tempId: "tmp-project",
          command: { type: "ProjectAdd", args: { name: "New Project" } },
        },
        now,
      ),
      newEntry(
        {
          command: {
            type: "TaskUpdate",
            args: { id: "tmp-task", project_id: "tmp-project" },
          },
        },
        now,
      ),
      newEntry(
        {
          command: {
            type: "TaskUpdate",
            args: { id: "tmp-task", title: "Moved task" },
          },
        },
        now,
      ),
    ];

    const compacted = compactLocalOutbox(entries);
    expect(compacted.entries.map((entry) => entry.queued.command.type)).toEqual(
      ["TaskAdd", "ProjectAdd", "TaskUpdate"],
    );
    expect(compacted.entries[2]?.queued.command).toEqual({
      type: "TaskUpdate",
      args: {
        id: "tmp-task",
        project_id: "tmp-project",
        title: "Moved task",
      },
    });
  });
});

describe("rejected-change context and cascade retry/discard", () => {
  test("sanitizes raw prefixes and stack traces in cleanRejectionError", () => {
    expect(
      cleanRejectionError(
        "error: Error: project not found\n    at syncHandler (/app/src/sync.ts:42:9)",
      ),
    ).toBe("Project not found");
    expect(cleanRejectionError("   at Object.<anonymous> (index.ts:1:1)")).toBe(
      "The server rejected this change.",
    );
  });

  test("enriches rejected entries with action label, target title, clean error, and cascade retry/discard", () => {
    const now = "2026-12-07T00:00:00.000Z";
    const addEntry = {
      ...newEntry(
        {
          tempId: "tmp-1",
          command: {
            type: "TaskAdd",
            args: { title: "Ship release", project_id: "proj-1" },
          },
        },
        now,
      ),
      rejection: "error: project not found\n    at sync.ts:10:4",
    };
    const updateEntry = {
      ...newEntry(
        {
          command: {
            type: "TaskUpdate",
            args: { id: "tmp-1", priority: Priority.P1 },
          },
        },
        now,
      ),
      rejection: "error: task not found",
      attachmentCommentId: "att-1",
    };
    const completeEntry = {
      ...newEntry(
        { command: { type: "TaskComplete", args: { id: "tmp-1" } } },
        now,
      ),
      rejection: "error: task not found",
    };

    const record: WorkspaceRecord = {
      ...createWorkspace(false, now),
      outbox: [addEntry, updateEntry, completeEntry],
    };

    const described = describeRejectedChanges(record);
    expect(described).toHaveLength(3);
    expect(described[0]).toMatchObject({
      actionLabel: "Add task",
      targetTitle: "Ship release",
      cleanError: "Project not found",
      dependentCount: 2,
    });
    expect(described[0]?.cascadeHint).toContain("2 later changes depend");

    expect(described[1]).toMatchObject({
      actionLabel: "Update task",
      targetTitle: "Ship release",
      cleanError: "Task not found",
      blockedByUuid: addEntry.queued.uuid,
    });
    expect(described[1]?.cascadeHint).toContain("Add task");
    expect(described[1]?.cascadeHint).toContain("Ship release");

    expect(described[2]).toMatchObject({
      actionLabel: "Complete task",
      targetTitle: "Ship release",
      blockedByUuid: addEntry.queued.uuid,
    });

    const retriedFromChild = retryOutboxDraft(
      record,
      completeEntry.queued.uuid,
    );
    expect(
      retriedFromChild.outbox.every((entry) => entry.rejection === undefined),
    ).toBe(true);
    expect(
      retriedFromChild.outbox.map((entry) => entry.queued.command.type),
    ).toEqual(["TaskAdd", "TaskUpdate", "TaskComplete"]);

    const discarded = discardOutboxDraftWithAttachments(
      record,
      addEntry.queued.uuid,
    );
    expect(discarded.record.outbox).toHaveLength(0);
    expect(discarded.droppedAttachmentCommentIds).toEqual(["att-1"]);
  });
});
