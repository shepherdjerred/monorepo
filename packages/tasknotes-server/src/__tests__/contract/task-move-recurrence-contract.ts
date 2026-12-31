import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { executeSync } from "../../v1/sync.ts";
import type { FacetStore } from "../../v1/types.ts";

const USER_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

function rescheduleCmd(uuid: string, ids: string[]) {
  return {
    uuid,
    command: {
      type: "TaskReschedule",
      args: {
        tasks: ids.map((id) => ({ id, due_date: "2026-04-03" })),
      },
    },
  };
}

async function createHierarchyFixture(store: FacetStore) {
  const studio = await store.createProject({ userId: USER_ID, name: "Studio" });
  const home = await store.createProject({ userId: USER_ID, name: "Home" });
  const parent = await store.createTask({
    userId: USER_ID,
    projectId: studio.id,
    title: "Parent",
  });
  const child = await store.createTask({
    userId: USER_ID,
    projectId: studio.id,
    title: "Child",
    parentId: parent.id,
  });
  return { studio, home, parent, child };
}

function registerTaskMoveTests(getStore: () => FacetStore): void {
  test("moves a hierarchy and its orders atomically, rejects stale children, and detaches a child alone", async () => {
    const store = getStore();
    const { studio, home, parent, child } = await createHierarchyFixture(store);
    const moveParent = { id: parent.id, project_id: home.id, child_order: 1 };
    const moveChild = {
      id: child.id,
      project_id: home.id,
      parent_id: parent.id,
      child_order: 2,
    };
    const runMove = (id: string, tasks: (typeof moveParent)[]) =>
      executeSync(store, USER_ID, {
        commands: [
          { uuid: id, command: { type: "TaskMove", args: { tasks } } },
        ],
      });

    const rejected = await runMove("missing-child", [moveParent]);
    expect(rejected.sync_status["missing-child"]).toContain("error");
    const unchangedParent = await store.getTask(parent.id, USER_ID);
    expect(unchangedParent?.project_id).toBe(studio.id);

    const moved = await runMove("together", [moveParent, moveChild]);
    expect(moved.sync_status["together"]).toBe("ok");
    const together = await store.getTask(child.id, USER_ID);
    expect(together?.project_id).toBe(home.id);
    expect(together?.parent_id).toBe(parent.id);

    const separated = await runMove("separate", [
      { ...moveParent, id: child.id, project_id: studio.id },
    ]);
    expect(separated.sync_status["separate"]).toBe("ok");
    const detached = await store.getTask(child.id, USER_ID);
    expect(detached?.project_id).toBe(studio.id);
    expect(detached?.parent_id).toBeUndefined();
  });

  test("TaskUpdate rejects cross-project parent/child orphans and reparenting cycles, then allows detached moves", async () => {
    const store = getStore();
    const { studio, home, parent, child } = await createHierarchyFixture(store);

    const moveParentUpdate = await executeSync(store, USER_ID, {
      commands: [
        {
          uuid: "upd-parent-project",
          command: {
            type: "TaskUpdate",
            args: { id: parent.id, project_id: home.id },
          },
        },
      ],
    });
    expect(moveParentUpdate.sync_status["upd-parent-project"]).toContain(
      "error",
    );
    const stillInStudio = await store.getTask(parent.id, USER_ID);
    expect(stillInStudio?.project_id).toBe(studio.id);

    const cycleUpdate = await executeSync(store, USER_ID, {
      commands: [
        {
          uuid: "upd-cycle",
          command: {
            type: "TaskUpdate",
            args: { id: parent.id, parent_id: child.id },
          },
        },
      ],
    });
    expect(cycleUpdate.sync_status["upd-cycle"]).toContain("error");

    const detachAndMove = await executeSync(store, USER_ID, {
      commands: [
        {
          uuid: "upd-detach-move",
          command: {
            type: "TaskUpdate",
            args: { id: child.id, project_id: home.id, parent_id: "" },
          },
        },
      ],
    });
    expect(detachAndMove.sync_status["upd-detach-move"]).toBe("ok");
    const movedChild = await store.getTask(child.id, USER_ID);
    expect(movedChild?.project_id).toBe(home.id);
    expect(movedChild?.parent_id).toBeUndefined();

    const moveParentAfter = await executeSync(store, USER_ID, {
      commands: [
        {
          uuid: "upd-parent-now-safe",
          command: {
            type: "TaskUpdate",
            args: { id: parent.id, project_id: home.id },
          },
        },
      ],
    });
    expect(moveParentAfter.sync_status["upd-parent-now-safe"]).toBe("ok");
    const movedParent = await store.getTask(parent.id, USER_ID);
    expect(movedParent?.project_id).toBe(home.id);
  });
}

function registerRecurrenceAndRescheduleTests(
  createStore: () => Promise<FacetStore> | FacetStore,
  getStore: () => FacetStore,
): void {
  test("advances DAILY, WEEKLY, MONTHLY recurring tasks and marks completed on UNTIL exhaustion", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-06-01T12:00:00Z"));
    const timedStore = await createStore();
    await timedStore.getOrCreateUser(USER_ID);

    const created = await executeSync(timedStore, USER_ID, {
      commands: [
        {
          uuid: "rec-add-daily",
          temp_id: "tmp-daily",
          command: {
            type: "TaskAdd",
            args: {
              title: "Daily vitamins",
              due_date: "2026-06-01",
              recurrence_rule: "FREQ=DAILY;UNTIL=20260602",
            },
          },
        },
        {
          uuid: "rec-add-weekly",
          temp_id: "tmp-weekly",
          command: {
            type: "TaskAdd",
            args: {
              title: "Weekly standup",
              due_date: "2026-11-16",
              recurrence_rule: "FREQ=WEEKLY;BYDAY=MO,TH",
            },
          },
        },
        {
          uuid: "rec-add-monthly",
          temp_id: "tmp-monthly",
          command: {
            type: "TaskAdd",
            args: {
              title: "Monthly rent",
              due_date: "2026-06-01",
              recurrence_rule: "FREQ=MONTHLY;BYMONTHDAY=1",
            },
          },
        },
      ],
    });

    const dailyId = created.temp_id_mapping["tmp-daily"] ?? "";
    const weeklyId = created.temp_id_mapping["tmp-weekly"] ?? "";
    const monthlyId = created.temp_id_mapping["tmp-monthly"] ?? "";

    const step1 = await executeSync(timedStore, USER_ID, {
      sync_token: created.sync_token,
      commands: [
        {
          uuid: "rec-c1",
          command: { type: "TaskComplete", args: { id: dailyId } },
        },
        {
          uuid: "rec-c2",
          command: { type: "TaskComplete", args: { id: weeklyId } },
        },
        {
          uuid: "rec-c3",
          command: { type: "TaskComplete", args: { id: monthlyId } },
        },
      ],
    });

    const dailyAfter1 = step1.tasks.find((t) => t.id === dailyId);
    const weeklyAfter1 = step1.tasks.find((t) => t.id === weeklyId);
    const monthlyAfter1 = step1.tasks.find((t) => t.id === monthlyId);

    expect(dailyAfter1?.due_date).toBe("2026-06-02");
    expect(dailyAfter1?.completed).toBe(false);
    expect(weeklyAfter1?.due_date).toBe("2026-11-19");
    expect(weeklyAfter1?.completed).toBe(false);
    expect(monthlyAfter1?.due_date).toBe("2026-07-01");
    expect(monthlyAfter1?.completed).toBe(false);

    const finalDaily = await timedStore.completeTask(dailyId, USER_ID);
    expect(finalDaily?.completed).toBe(true);
    expect(finalDaily?.completed_at).toBeDefined();

    const finalMonthly = await timedStore.completeTask(monthlyId, USER_ID);
    expect(finalMonthly?.completed).toBe(false);
    expect(finalMonthly?.due_date).toBe("2026-08-01");

    await timedStore.deleteTask(dailyId, USER_ID);
    expect(await timedStore.completeTask(dailyId, USER_ID)).toBeNull();
  });

  test("group reschedule is atomic, resolves temporary IDs, and is idempotent on replay", async () => {
    const store = getStore();
    const adds = ["a", "b"].map((key) => ({
      uuid: `resched-add-${key}`,
      temp_id: key,
      command: {
        type: "TaskAdd",
        args: { title: key, due_date: "2026-01-01" },
      },
    }));

    const failed = await executeSync(store, USER_ID, {
      commands: [...adds, rescheduleCmd("invalid", ["a", "b", "absent"])],
    });
    expect(failed.sync_status["invalid"]).toContain("error");
    expect(failed.tasks.map((task) => task.due_date)).toEqual([
      "2026-01-01",
      "2026-01-01",
    ]);

    const commands = [...adds, rescheduleCmd("valid", ["a", "b"])];
    const moved = await executeSync(store, USER_ID, { commands });
    expect(moved.sync_status["valid"]).toBe("ok");
    expect(moved.tasks.map((task) => task.due_date)).toEqual([
      "2026-04-03",
      "2026-04-03",
    ]);

    const replayed = await executeSync(store, USER_ID, { commands });
    expect(replayed.sync_token).toBe(moved.sync_token);
  });
}

export function describeTaskMoveAndRecurrenceContract(
  createStore: () => Promise<FacetStore> | FacetStore,
): void {
  describe("Task-Move, Hierarchy, Recurrence & Group Reschedule", () => {
    let store: FacetStore;

    beforeEach(async () => {
      store = await createStore();
      await store.getOrCreateUser(USER_ID);
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    registerTaskMoveTests(() => store);
    registerRecurrenceAndRescheduleTests(createStore, () => store);
  });
}
