import { beforeEach, describe, expect, test } from "vitest";
import { Hono } from "hono";
import { z } from "zod";
import { InMemoryFacetStore } from "../v1/stores/in-memory-store.ts";
import { v1Routes } from "../v1/routes.ts";

const TaskSchema = z.object({
  id: z.string(),
  user_id: z.string(),
  project_id: z.string(),
  title: z.string(),
  description: z.string(),
  priority: z.string(),
  child_order: z.number(),
  completed: z.boolean(),
  is_deleted: z.boolean(),
});

const ProjectSchema = z.object({
  id: z.string(),
  user_id: z.string(),
  name: z.string(),
  color: z.string(),
  is_favorite: z.boolean(),
  is_archived: z.boolean(),
  is_deleted: z.boolean(),
});

const USER_ID = "11111111-2222-3333-4444-555555555555";
const AUTH_HEADER = {
  "x-user-id": USER_ID,
  "content-type": "application/json",
};

describe("v1 CRUD Endpoints", () => {
  let store: InMemoryFacetStore;
  let app: Hono;

  beforeEach(() => {
    store = new InMemoryFacetStore();
    app = new Hono();
    app.route("/", v1Routes({ store }));
  });

  test("CRUD endpoints for tasks and projects", async () => {
    const projRes = await app.request("/api/v1/projects", {
      method: "POST",
      headers: AUTH_HEADER,
      body: JSON.stringify({ name: "Work", color: "red" }),
    });
    expect(projRes.status).toBe(200);
    const project = ProjectSchema.parse(await projRes.json());
    expect(project.name).toBe("Work");

    const taskRes = await app.request("/api/v1/tasks", {
      method: "POST",
      headers: AUTH_HEADER,
      body: JSON.stringify({
        title: "Finish report",
        project_id: project.id,
        priority: "P1",
      }),
    });
    expect(taskRes.status).toBe(200);
    const task = TaskSchema.parse(await taskRes.json());
    expect(task.title).toBe("Finish report");
    expect(task.completed).toBe(false);

    const closeRes = await app.request(`/api/v1/tasks/${task.id}/close`, {
      method: "POST",
      headers: AUTH_HEADER,
    });
    expect(closeRes.status).toBe(204);

    const checkClosed = await app.request(`/api/v1/tasks/${task.id}`, {
      method: "GET",
      headers: AUTH_HEADER,
    });
    const closedTask = TaskSchema.parse(await checkClosed.json());
    expect(closedTask.completed).toBe(true);

    const reopenRes = await app.request(`/api/v1/tasks/${task.id}/reopen`, {
      method: "POST",
      headers: AUTH_HEADER,
    });
    expect(reopenRes.status).toBe(204);

    const checkReopened = await app.request(`/api/v1/tasks/${task.id}`, {
      method: "GET",
      headers: AUTH_HEADER,
    });
    const reopenedTask = TaskSchema.parse(await checkReopened.json());
    expect(reopenedTask.completed).toBe(false);

    const delTaskRes = await app.request(`/api/v1/tasks/${task.id}`, {
      method: "DELETE",
      headers: AUTH_HEADER,
    });
    expect(delTaskRes.status).toBe(204);

    const listRes = await app.request("/api/v1/tasks", {
      method: "GET",
      headers: AUTH_HEADER,
    });
    expect(listRes.status).toBe(200);
    const tasksList = z.array(TaskSchema).parse(await listRes.json());
    expect(tasksList).toHaveLength(0);

    const delProjRes = await app.request(`/api/v1/projects/${project.id}`, {
      method: "DELETE",
      headers: AUTH_HEADER,
    });
    expect(delProjRes.status).toBe(204);
  });
});
