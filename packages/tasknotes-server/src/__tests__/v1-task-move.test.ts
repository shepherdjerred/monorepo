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
import { moveTasks } from "../v1/task-move.ts";
import type { FacetStore } from "../v1/types.ts";

test("REST PATCH rejects moving a child to another project without clearing parent_id with HTTP 400", async () => {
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

  const moveChildRest = await app.request(`/api/v1/tasks/${child.id}`, {
    method: "PATCH",
    headers: { "x-user-id": user, "content-type": "application/json" },
    body: JSON.stringify({ project_id: home.id }),
  });
  expect(moveChildRest.status).toBe(400);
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
