import { Hono } from "hono";
import { expect, test } from "vitest";
import { v1Routes } from "../v1/routes.ts";
import { InMemoryFacetStore } from "../v1/stores/in-memory-store.ts";
import {
  type PrismaTaskRefsDb,
  validatePrismaTaskRefs,
} from "../v1/stores/prisma-task-refs.ts";
import {
  createPrismaTask,
  type PrismaTaskCreateDb,
} from "../v1/stores/prisma-tasks.ts";
import { executeSync } from "../v1/sync.ts";
import { moveTasks } from "../v1/task-move.ts";
import type { FacetStore } from "../v1/types.ts";

test("moves a hierarchy and its orders atomically, rejects stale children, and detaches a child alone", async () => {
  const store = new InMemoryFacetStore();
  const user = "private-user";
  await store.getOrCreateUser(user);
  const [studio, home] = await Promise.all(
    ["Studio", "Home"].map((name) =>
      store.createProject({ userId: user, name }),
    ),
  );
  if (!studio || !home) throw new Error("Missing project fixture");
  const parent = await store.createTask({
    userId: user,
    projectId: studio.id,
    title: "Print",
  });
  const child = await store.createTask({
    userId: user,
    projectId: studio.id,
    title: "Mat",
    parentId: parent.id,
  });
  const moveParent = { id: parent.id, project_id: home.id, child_order: 1 };
  const moveChild = {
    id: child.id,
    project_id: home.id,
    parent_id: parent.id,
    child_order: 2,
  };
  const move = (id: string, tasks: (typeof moveParent)[]) =>
    executeSync(store, user, {
      commands: [{ uuid: id, command: { type: "TaskMove", args: { tasks } } }],
    });
  const rejected = await move("missing-child", [moveParent]);
  expect(rejected.sync_status["missing-child"]).toContain("error");
  const original = await store.getTask(parent.id, user);
  expect(original?.project_id).toBe(studio.id);
  const moved = await move("together", [moveParent, moveChild]);
  expect(moved.sync_status["together"]).toBe("ok");
  const together = await store.getTask(child.id, user);
  expect(together?.parent_id).toBe(parent.id);
  const detach = { ...moveParent, id: child.id, project_id: studio.id };
  const separated = await move("separate", [detach]);
  expect(separated.sync_status["separate"]).toBe("ok");
  const detached = await store.getTask(child.id, user);
  expect(detached?.parent_id).toBeUndefined();
});

test("TaskUpdate and REST PATCH reject cross-project parent/child orphans and cycles", async () => {
  const store = new InMemoryFacetStore();
  const app = new Hono();
  app.route("/", v1Routes({ store }));
  const user = "private-user";
  await store.getOrCreateUser(user);
  const studio = await store.createProject({ userId: user, name: "Studio" });
  const home = await store.createProject({ userId: user, name: "Home" });
  const parent = await store.createTask({
    userId: user,
    projectId: studio.id,
    title: "Parent",
  });
  const child = await store.createTask({
    userId: user,
    projectId: studio.id,
    title: "Child",
    parentId: parent.id,
  });

  // Moving parent to another project via TaskUpdate while child remains in Studio fails
  const moveParentUpdate = await executeSync(store, user, {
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
  expect(moveParentUpdate.sync_status["upd-parent-project"]).toContain("error");
  const unchangedParent = await store.getTask(parent.id, user);
  expect(unchangedParent?.project_id).toBe(studio.id);

  // Moving child to another project without clearing parent_id via REST PATCH returns 400
  const moveChildRest = await app.request(`/api/v1/tasks/${child.id}`, {
    method: "PATCH",
    headers: { "x-user-id": user, "content-type": "application/json" },
    body: JSON.stringify({ project_id: home.id }),
  });
  expect(moveChildRest.status).toBe(400);

  // Reparenting parent under its own child (cycle) fails
  const cycleUpdate = await executeSync(store, user, {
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

  // Detaching child (parent_id: "") while moving it to Home succeeds
  const detachAndMove = await executeSync(store, user, {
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
  const movedChild = await store.getTask(child.id, user);
  expect(movedChild?.project_id).toBe(home.id);
  expect(movedChild?.parent_id).toBeUndefined();

  // Now parent has no children in Studio, so moving parent to Home succeeds
  const moveParentAfter = await executeSync(store, user, {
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
  const movedParent = await store.getTask(parent.id, user);
  expect(movedParent?.project_id).toBe(home.id);
});

test("validatePrismaTaskRefs rejects moving a parent with children in another project and cross-project parentId", async () => {
  const tasks = new Map<
    string,
    { id: string; userId: string; projectId: string; parentId: string | null }
  >([
    [
      "parent-1",
      { id: "parent-1", userId: "u1", projectId: "proj-a", parentId: null },
    ],
    [
      "child-1",
      {
        id: "child-1",
        userId: "u1",
        projectId: "proj-a",
        parentId: "parent-1",
      },
    ],
  ]);

  const mockPrisma: PrismaTaskRefsDb = {
    project: {
      findFirst: ({ where }) =>
        Promise.resolve(
          where.id === "proj-a" || where.id === "proj-b"
            ? { id: where.id }
            : null,
        ),
    },
    section: {
      findFirst: () => Promise.resolve(null),
    },
    task: {
      findFirst: ({ where }) => {
        if (where.id !== undefined) {
          const found = tasks.get(where.id);
          return Promise.resolve(found?.userId === where.userId ? found : null);
        }
        if (where.parentId !== undefined) {
          const notProjectId = where.projectId?.not;
          for (const candidate of tasks.values()) {
            if (
              candidate.userId === where.userId &&
              candidate.parentId === where.parentId &&
              (notProjectId === undefined ||
                candidate.projectId !== notProjectId)
            ) {
              return Promise.resolve(candidate);
            }
          }
        }
        return Promise.resolve(null);
      },
    },
  };

  await expect(
    validatePrismaTaskRefs(mockPrisma, "u1", {
      taskId: "parent-1",
      projectId: "proj-b",
      sectionId: undefined,
      currentProjectId: "proj-a",
      currentParentId: null,
    }),
  ).rejects.toThrow(/share a project/i);

  await expect(
    validatePrismaTaskRefs(mockPrisma, "u1", {
      taskId: "child-1",
      projectId: "proj-b",
      sectionId: undefined,
      currentProjectId: "proj-a",
      currentParentId: "parent-1",
    }),
  ).rejects.toThrow(/share a project/i);

  await expect(
    validatePrismaTaskRefs(mockPrisma, "u1", {
      taskId: "child-1",
      projectId: "proj-b",
      sectionId: undefined,
      parentId: null,
      currentProjectId: "proj-a",
      currentParentId: "parent-1",
    }),
  ).resolves.toBeUndefined();
});

test("createPrismaTask locks the user row before validating parent/project refs and inserting", async () => {
  const events: string[] = [];
  const now = new Date("2026-12-07T00:00:00.000Z");
  const mockPrisma: PrismaTaskCreateDb = {
    $queryRaw: () => {
      events.push("lockUser");
      return Promise.resolve([{ id: "u1" }]);
    },
    project: {
      findFirst: () => {
        events.push("project.findFirst");
        return Promise.resolve({ id: "proj-a" });
      },
    },
    section: {
      findFirst: () => Promise.resolve(null),
    },
    label: {
      findMany: () => Promise.resolve([]),
    },
    mutationEvent: {
      create: () => Promise.resolve(null),
    },
    task: {
      findFirst: () => {
        events.push("task.findFirst");
        return Promise.resolve({
          id: "parent-1",
          projectId: "proj-a",
          parentId: null,
        });
      },
      create: () => {
        events.push("task.create");
        return Promise.resolve({
          id: "child-new",
          userId: "u1",
          projectId: "proj-a",
          sectionId: null,
          parentId: "parent-1",
          title: "Child",
          description: "",
          priority: "P4",
          childOrder: 0,
          dueDate: null,
          dueDatetime: null,
          dueTimezone: null,
          dueString: null,
          isRecurring: false,
          recurrenceRule: null,
          deadline: null,
          recurrenceBasis: null,
          completed: false,
          completedAt: null,
          isDeleted: false,
          syncSeq: 2n,
          createdAt: now,
          updatedAt: now,
          labels: [],
          comments: [],
        });
      },
    },
  };

  const created = await createPrismaTask(
    {
      prisma: mockPrisma,
      audit: undefined,
      nextSyncSeq: () => {
        events.push("nextSyncSeq");
        return Promise.resolve(2n);
      },
      onCommit: () => {
        // noop
      },
    },
    {
      userId: "u1",
      projectId: "proj-a",
      parentId: "parent-1",
      title: "Child",
    },
  );

  expect(created.id).toBe("child-new");
  expect(events).toEqual([
    "lockUser",
    "project.findFirst",
    "task.findFirst",
    "nextSyncSeq",
    "task.create",
  ]);
});

test("moveTasks locks the user inside the transaction before reading tasks so concurrently added children are rejected", async () => {
  const base = new InMemoryFacetStore();
  const user = "race-user";
  await base.getOrCreateUser(user);
  const studio = await base.createProject({ userId: user, name: "Studio" });
  const home = await base.createProject({ userId: user, name: "Home" });
  const parent = await base.createTask({
    userId: user,
    projectId: studio.id,
    title: "Parent",
  });

  const events: string[] = [];
  let injectedConcurrentChild = false;
  const wrap = (inner: FacetStore): FacetStore => ({
    ...inner,
    transaction: async (fn) => {
      events.push("transaction");
      return await inner.transaction(async (tx) => await fn(wrap(tx)));
    },
    lockUser: async (uid) => {
      events.push("lockUser");
      await inner.lockUser(uid);
      if (!injectedConcurrentChild) {
        injectedConcurrentChild = true;
        // Simulate a concurrent writer committing a new child right before moveTasks acquires the user lock.
        await inner.createTask({
          userId: user,
          projectId: studio.id,
          parentId: parent.id,
          title: "Concurrent child",
        });
      }
    },
    listTasks: async (filter) => {
      events.push("listTasks");
      return await inner.listTasks(filter);
    },
    updateTask: async (id, uid, data) => {
      events.push("updateTask");
      return await inner.updateTask(id, uid, data);
    },
  });

  await expect(
    moveTasks(
      wrap(base),
      user,
      [{ id: parent.id, project_id: home.id, child_order: 1 }],
      {},
    ),
  ).rejects.toThrow(/share a project/i);

  expect(events.slice(0, 3)).toEqual(["transaction", "lockUser", "listTasks"]);
  expect(events).not.toContain("updateTask");
  const unchangedParent = await base.getTask(parent.id, user);
  expect(unchangedParent?.project_id).toBe(studio.id);
});
