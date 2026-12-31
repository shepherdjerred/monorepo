import { beforeEach, describe, expect, test } from "vitest";
import { Priority } from "../../protocol/generated.ts";
import { executeSync } from "../../v1/sync.ts";
import type { FacetStore } from "../../v1/types.ts";

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function registerSyncCoreTests(getStore: () => FacetStore): void {
  test("initial empty sync auto-creates Inbox once, returns seq:<N>, and supports fallback full-sync tokens", async () => {
    const store = getStore();
    const initial = await executeSync(store, USER_A, {});
    expect(initial.full_sync).toBe(true);
    expect(initial.sync_token).toMatch(/^seq:[1-9]\d*$/);
    expect(initial.projects).toHaveLength(1);
    expect(initial.projects[0]?.name).toBe("Inbox");
    expect(initial.projects[0]?.is_inbox).toBe(true);

    const delta = await executeSync(store, USER_A, {
      sync_token: initial.sync_token,
    });
    expect(delta.full_sync).toBe(false);
    expect(delta.sync_token).toBe(initial.sync_token);
    expect(delta.projects).toHaveLength(0);
    expect(delta.tasks).toHaveLength(0);

    for (const fallbackToken of [
      "*",
      "seq:0",
      "",
      "2026-01-01T00:00:00.000Z",
    ]) {
      const full = await executeSync(store, USER_A, {
        sync_token: fallbackToken,
      });
      expect(full.full_sync).toBe(true);
      expect(full.projects).toHaveLength(1);
    }
  });

  test("offline batch resolves temp_ids across project, section, label, and task creation", async () => {
    const store = getStore();
    const batch = await executeSync(store, USER_A, {
      commands: [
        {
          uuid: "cmd-p1",
          temp_id: "temp-proj-1",
          command: {
            type: "ProjectAdd",
            args: { name: "Project Alpha", color: "blue" },
          },
        },
        {
          uuid: "cmd-s1",
          temp_id: "temp-sec-1",
          command: {
            type: "SectionAdd",
            args: { project_id: "temp-proj-1", name: "Next" },
          },
        },
        {
          uuid: "cmd-l1",
          temp_id: "temp-lbl-1",
          command: {
            type: "LabelAdd",
            args: { name: "urgent", color: "red" },
          },
        },
        {
          uuid: "cmd-t1",
          temp_id: "temp-task-1",
          command: {
            type: "TaskAdd",
            args: {
              title: "Task with temp refs",
              project_id: "temp-proj-1",
              section_id: "temp-sec-1",
              label_ids: ["temp-lbl-1"],
              priority: Priority.P1,
            },
          },
        },
      ],
    });

    expect(batch.sync_status["cmd-p1"]).toBe("ok");
    expect(batch.sync_status["cmd-s1"]).toBe("ok");
    expect(batch.sync_status["cmd-l1"]).toBe("ok");
    expect(batch.sync_status["cmd-t1"]).toBe("ok");

    const realProjectId = batch.temp_id_mapping["temp-proj-1"];
    const realSectionId = batch.temp_id_mapping["temp-sec-1"];
    const realLabelId = batch.temp_id_mapping["temp-lbl-1"];
    const realTaskId = batch.temp_id_mapping["temp-task-1"];

    const createdTask = batch.tasks.find((t) => t.id === realTaskId);
    expect(createdTask?.title).toBe("Task with temp refs");
    expect(createdTask?.project_id).toBe(realProjectId);
    expect(createdTask?.section_id).toBe(realSectionId);
    expect(createdTask?.label_ids).toEqual([realLabelId]);
    expect(createdTask?.priority).toBe("P1");
  });

  test("ProcessedCommand replay is idempotent and restores temp_id_mapping for follow-up commands", async () => {
    const store = getStore();
    const cmd = {
      uuid: "cmd-replay-uuid-1",
      temp_id: "tmp-replay-task",
      command: {
        type: "TaskAdd",
        args: { title: "Network retry task", priority: Priority.P2 },
      },
    };

    const first = await executeSync(store, USER_A, { commands: [cmd] });
    const realId = first.temp_id_mapping["tmp-replay-task"];
    expect(first.sync_status["cmd-replay-uuid-1"]).toBe("ok");
    expect(realId).toBeDefined();

    const retry = await executeSync(store, USER_A, {
      sync_token: first.sync_token,
      commands: [
        cmd,
        {
          uuid: "cmd-replay-followup",
          command: {
            type: "TaskUpdate",
            args: {
              id: "tmp-replay-task",
              title: "Updated via replayed temp_id",
            },
          },
        },
      ],
    });

    expect(retry.sync_status["cmd-replay-uuid-1"]).toBe("ok");
    expect(retry.sync_status["cmd-replay-followup"]).toBe("ok");
    expect(retry.temp_id_mapping["tmp-replay-task"]).toBe(realId);
    expect(retry.tasks).toHaveLength(1);
    expect(retry.tasks[0]?.id).toBe(realId);
    expect(retry.tasks[0]?.title).toBe("Updated via replayed temp_id");
    expect(await store.countActiveTasks()).toBe(1);
  });

  test("delta sync returns only modified entities and includes soft-delete tombstones while full sync omits them", async () => {
    const store = getStore();
    const created = await executeSync(store, USER_A, {
      commands: [
        {
          uuid: "cmd-delta-1",
          temp_id: "tmp-delta-1",
          command: {
            type: "TaskAdd",
            args: { title: "Original Title", priority: Priority.P3 },
          },
        },
      ],
    });
    const taskId = created.temp_id_mapping["tmp-delta-1"] ?? "";

    const updated = await executeSync(store, USER_A, {
      sync_token: created.sync_token,
      commands: [
        {
          uuid: "cmd-delta-2",
          command: {
            type: "TaskUpdate",
            args: { id: taskId, title: "Updated Title" },
          },
        },
      ],
    });
    expect(updated.full_sync).toBe(false);
    expect(updated.tasks).toHaveLength(1);
    expect(updated.tasks[0]?.title).toBe("Updated Title");
    expect(updated.projects).toHaveLength(0);

    const deleted = await executeSync(store, USER_A, {
      sync_token: updated.sync_token,
      commands: [
        {
          uuid: "cmd-delta-3",
          command: { type: "TaskDelete", args: { id: taskId } },
        },
      ],
    });
    expect(deleted.sync_status["cmd-delta-3"]).toBe("ok");
    expect(deleted.tasks).toHaveLength(1);
    expect(deleted.tasks[0]?.is_deleted).toBe(true);

    const fullAfterDelete = await executeSync(store, USER_A, {});
    expect(fullAfterDelete.tasks).toHaveLength(0);
    expect(
      await store.listTasks({ userId: USER_A, includeDeleted: false }),
    ).toHaveLength(0);
  });
}

function registerSyncIsolationTests(getStore: () => FacetStore): void {
  test("isolates failing commands via savepoints and rolls back explicit transactions on error", async () => {
    const store = getStore();
    const batch = await executeSync(store, USER_A, {
      commands: [
        {
          uuid: "iso-valid-1",
          temp_id: "tmp-iso-1",
          command: { type: "TaskAdd", args: { title: "Valid Before" } },
        },
        {
          uuid: "iso-bad-update",
          command: {
            type: "TaskUpdate",
            args: { id: "nonexistent-task-id", title: "Should Fail" },
          },
        },
        {
          uuid: "iso-bad-type",
          command: { type: "UnknownCommandVariant", args: {} },
        },
        {
          uuid: "iso-valid-2",
          temp_id: "tmp-iso-2",
          command: { type: "TaskAdd", args: { title: "Valid After" } },
        },
      ],
    });

    expect(batch.sync_status["iso-valid-1"]).toBe("ok");
    expect(batch.sync_status["iso-bad-update"]).toMatch(/^error:/);
    expect(batch.sync_status["iso-bad-type"]).toMatch(/^error:/);
    expect(batch.sync_status["iso-valid-2"]).toBe("ok");
    expect(batch.tasks).toHaveLength(2);

    const project = await store.createProject({
      userId: USER_A,
      name: "Tx Rollback Test",
    });
    await expect(
      store.transaction(async (tx) => {
        await tx.createTask({
          userId: USER_A,
          projectId: project.id,
          title: "Will Rollback",
        });
        throw new Error("force rollback");
      }),
    ).rejects.toThrow("force rollback");

    expect(
      await store.listTasks({ userId: USER_A, projectId: project.id }),
    ).toHaveLength(0);
  });

  test("clears nullable fields when empty string is passed on TaskUpdate and ProjectUpdate", async () => {
    const store = getStore();
    const setup = await executeSync(store, USER_A, {
      commands: [
        {
          uuid: "clr-p1",
          temp_id: "tmp-p-parent",
          command: { type: "ProjectAdd", args: { name: "ParentProj" } },
        },
        {
          uuid: "clr-p2",
          temp_id: "tmp-p-child",
          command: {
            type: "ProjectAdd",
            args: { name: "ChildProj", parent_id: "tmp-p-parent" },
          },
        },
        {
          uuid: "clr-s1",
          temp_id: "tmp-sec-1",
          command: {
            type: "SectionAdd",
            args: { project_id: "tmp-p-child", name: "Backlog" },
          },
        },
        {
          uuid: "clr-t-parent",
          temp_id: "tmp-t-parent",
          command: {
            type: "TaskAdd",
            args: { title: "Parent Task", project_id: "tmp-p-child" },
          },
        },
        {
          uuid: "clr-t-child",
          temp_id: "tmp-t-child",
          command: {
            type: "TaskAdd",
            args: {
              title: "Child Task",
              project_id: "tmp-p-child",
              section_id: "tmp-sec-1",
              parent_id: "tmp-t-parent",
              due_date: "2026-11-25",
              recurrence_rule: "FREQ=DAILY",
            },
          },
        },
      ],
    });

    const childProjId = setup.temp_id_mapping["tmp-p-child"] ?? "";
    const childTaskId = setup.temp_id_mapping["tmp-t-child"] ?? "";

    const cleared = await executeSync(store, USER_A, {
      sync_token: setup.sync_token,
      commands: [
        {
          uuid: "clr-upd-task",
          command: {
            type: "TaskUpdate",
            args: {
              id: childTaskId,
              section_id: "",
              parent_id: "",
              due_date: "",
              recurrence_rule: "",
            },
          },
        },
        {
          uuid: "clr-upd-proj",
          command: {
            type: "ProjectUpdate",
            args: { id: childProjId, parent_id: "" },
          },
        },
      ],
    });

    const updatedTask = cleared.tasks.find((t) => t.id === childTaskId);
    expect(updatedTask?.section_id).toBeUndefined();
    expect(updatedTask?.parent_id).toBeUndefined();
    expect(updatedTask?.due_date).toBeUndefined();
    expect(updatedTask?.recurrence_rule).toBeUndefined();
    expect(updatedTask?.is_recurring).toBe(false);
    expect(cleared.projects[0]?.parent_id).toBeUndefined();
  });

  test("scopes entity reads and mutations strictly by userId", async () => {
    const store = getStore();
    const userASync = await executeSync(store, USER_A, {
      commands: [
        {
          uuid: "ua-add",
          temp_id: "tmp-ua-task",
          command: { type: "TaskAdd", args: { title: "Secret A" } },
        },
      ],
    });
    const taskAId = userASync.temp_id_mapping["tmp-ua-task"] ?? "";

    expect(await store.getTask(taskAId, USER_B)).toBeNull();
    expect(
      await store.updateTask(taskAId, USER_B, { title: "Hijacked" }),
    ).toBeNull();
    expect(await store.deleteTask(taskAId, USER_B)).toBe(false);

    const userBAttempt = await executeSync(store, USER_B, {
      commands: [
        {
          uuid: "ub-steal",
          command: { type: "TaskDelete", args: { id: taskAId } },
        },
      ],
    });
    expect(userBAttempt.sync_status["ub-steal"]).toMatch(/^error:/);

    const stillThere = await store.getTask(taskAId, USER_A);
    expect(stillThere?.title).toBe("Secret A");
    expect(stillThere?.is_deleted).toBe(false);
  });
}

export function describeSyncContract(
  createStore: () => Promise<FacetStore> | FacetStore,
): void {
  describe("Sync & Delta Cursors", () => {
    let store: FacetStore;

    beforeEach(async () => {
      store = await createStore();
    });

    registerSyncCoreTests(() => store);
    registerSyncIsolationTests(() => store);
  });
}
