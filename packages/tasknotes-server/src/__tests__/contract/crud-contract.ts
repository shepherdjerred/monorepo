import { beforeEach, describe, expect, test } from "vitest";
import type { AuditContext } from "../../v1/auth-types.ts";
import { executeSync } from "../../v1/sync.ts";
import type { FacetStore } from "../../v1/types.ts";

const USER_ID = "11111111-2222-4333-8444-555555555555";

function makeAudit(overrides?: Partial<AuditContext>): AuditContext {
  return {
    source: "rest",
    requestId: crypto.randomUUID(),
    actorKind: "agent",
    actorName: "Contract Agent",
    tokenId: null,
    tokenPrefix: null,
    ...overrides,
  };
}

function registerCrudEntityTests(getStore: () => FacetStore): void {
  test("supports full CRUD lifecycle for projects, sections, tasks, labels, and filters", async () => {
    const store = getStore();
    const project = await store.createProject({
      userId: USER_ID,
      name: "Work",
      color: "red",
    });
    const loadedProject = await store.getProject(project.id, USER_ID);
    expect(loadedProject?.name).toBe("Work");

    const section = await store.createSection({
      userId: USER_ID,
      projectId: project.id,
      name: "In Progress",
    });
    const loadedSection = await store.getSection(section.id, USER_ID);
    expect(loadedSection?.name).toBe("In Progress");

    const task = await store.createTask({
      userId: USER_ID,
      projectId: project.id,
      sectionId: section.id,
      title: "Ship contract suite",
      priority: "P1",
    });
    expect(await store.countActiveTasks()).toBe(1);
    expect(task.completed).toBe(false);

    const completed = await store.completeTask(task.id, USER_ID);
    expect(completed?.completed).toBe(true);
    expect(completed?.completed_at).toBeDefined();

    const reopened = await store.updateTask(task.id, USER_ID, {
      completed: false,
      completedAt: null,
    });
    expect(reopened?.completed).toBe(false);
    expect(reopened?.completed_at).toBeUndefined();

    const filter = await store.createFilter({
      userId: USER_ID,
      name: "Urgent",
      query: "p1",
      color: "berry_red",
      isFavorite: true,
    });
    const loadedFilter = await store.getFilter(filter.id, USER_ID);
    expect(loadedFilter?.query).toBe("p1");

    const updatedFilter = await store.updateFilter(filter.id, USER_ID, {
      name: "Critical",
      query: "p1 & today",
    });
    expect(updatedFilter?.name).toBe("Critical");

    expect(await store.deleteFilter(filter.id, USER_ID)).toBe(true);
    expect(
      await store.listFilters({ userId: USER_ID, includeDeleted: false }),
    ).toHaveLength(0);
    expect(
      await store.listFilters({ userId: USER_ID, includeDeleted: true }),
    ).toHaveLength(1);

    expect(await store.deleteTask(task.id, USER_ID)).toBe(true);
    expect(await store.countActiveTasks()).toBe(0);
    expect(await store.deleteSection(section.id, USER_ID)).toBe(true);
    expect(await store.deleteProject(project.id, USER_ID)).toBe(true);
  });

  test("enforces section-to-project consistency on task create and update", async () => {
    const store = getStore();
    const projA = await store.createProject({
      userId: USER_ID,
      name: "Proj A",
    });
    const projB = await store.createProject({
      userId: USER_ID,
      name: "Proj B",
    });
    const secA = await store.createSection({
      userId: USER_ID,
      projectId: projA.id,
      name: "Sec A",
    });

    await expect(
      store.createTask({
        userId: USER_ID,
        projectId: projB.id,
        sectionId: secA.id,
        title: "Cross-project create",
      }),
    ).rejects.toThrow();

    const task = await store.createTask({
      userId: USER_ID,
      projectId: projA.id,
      sectionId: secA.id,
      title: "Valid section task",
    });

    await expect(
      store.updateTask(task.id, USER_ID, { projectId: projB.id }),
    ).rejects.toThrow();

    const movedClearingSection = await store.updateTask(task.id, USER_ID, {
      projectId: projB.id,
      sectionId: null,
    });
    expect(movedClearingSection?.project_id).toBe(projB.id);
    expect(movedClearingSection?.section_id).toBeUndefined();
  });

  test("soft-deleting a label removes it from associated tasks and advances task syncSeq", async () => {
    const store = getStore();
    const batch = await executeSync(store, USER_ID, {
      commands: [
        {
          uuid: "lbl-1",
          temp_id: "tmp-urgent",
          command: { type: "LabelAdd", args: { name: "urgent" } },
        },
        {
          uuid: "lbl-2",
          temp_id: "tmp-home",
          command: { type: "LabelAdd", args: { name: "home" } },
        },
        {
          uuid: "lbl-task",
          temp_id: "tmp-task",
          command: {
            type: "TaskAdd",
            args: {
              title: "Buy milk",
              label_ids: ["tmp-urgent", "tmp-home"],
            },
          },
        },
      ],
    });

    const urgentId = batch.temp_id_mapping["tmp-urgent"] ?? "";
    const homeId = batch.temp_id_mapping["tmp-home"] ?? "";
    const taskId = batch.temp_id_mapping["tmp-task"] ?? "";

    const afterDelete = await executeSync(store, USER_ID, {
      sync_token: batch.sync_token,
      commands: [
        {
          uuid: "lbl-del-1",
          command: { type: "LabelDelete", args: { id: urgentId } },
        },
      ],
    });

    expect(afterDelete.labels).toHaveLength(1);
    expect(afterDelete.labels[0]?.is_deleted).toBe(true);
    expect(afterDelete.tasks).toHaveLength(1);
    expect(afterDelete.tasks[0]?.id).toBe(taskId);
    expect(afterDelete.tasks[0]?.label_ids).toEqual([homeId]);

    await store.updateLabel(homeId, USER_ID, { isDeleted: true });
    const taskAfterPatch = await store.getTask(taskId, USER_ID);
    expect(taskAfterPatch?.label_ids).toEqual([]);
  });
}

function registerAttachmentAndAuditTests(getStore: () => FacetStore): void {
  test("stores and removes task comment attachments cleanly", async () => {
    const store = getStore();
    const project = await store.createProject({
      userId: USER_ID,
      name: "Files",
    });
    const task = await store.createTask({
      userId: USER_ID,
      projectId: project.id,
      title: "Review PDF",
    });
    const payload = new Uint8Array([10, 20, 30, 40]);
    const base64 = Buffer.from(payload).toString("base64");
    const commentId = crypto.randomUUID();

    const withComment = await store.updateTask(task.id, USER_ID, {
      appendComment: {
        comment: {
          id: commentId,
          body: "Attached notes",
          created_at: "2026-06-01T12:00:00.000Z",
          file_name: "notes.bin",
        },
        attachment_base64: base64,
      },
    });
    expect(withComment?.comments?.[0]?.id).toBe(commentId);

    const fetched = await store.getAttachment(task.id, commentId, USER_ID);
    expect(fetched).toEqual(payload);

    await store.updateTask(task.id, USER_ID, {
      removeAttachmentId: commentId,
    });
    expect(await store.getAttachment(task.id, commentId, USER_ID)).toBeNull();

    const afterRemoveComment = await store.updateTask(task.id, USER_ID, {
      removeCommentId: commentId,
    });
    expect(afterRemoveComment?.comments ?? []).toHaveLength(0);
  });

  test("manages API tokens and transactional mutation audit events with pagination and rollback", async () => {
    const store = getStore();
    const tokenHash = "a".repeat(64);
    const token = await store.createApiToken({
      userId: USER_ID,
      name: "Claude Contract",
      actorKind: "agent",
      tokenPrefix: "fct_contract",
      tokenHash,
      scopes: ["read", "write"],
    });
    expect(token.last_used_at).toBeNull();

    const authed = await store.authenticateApiToken(tokenHash);
    expect(authed?.id).toBe(token.id);
    const listedActive = await store.listApiTokens(USER_ID);
    expect(listedActive).toHaveLength(1);
    expect(listedActive[0]?.last_used_at).not.toBeNull();

    const auditedStore = store.withAuditContext(
      makeAudit({
        actorName: "Claude Contract",
        tokenId: token.id,
        tokenPrefix: token.token_prefix,
      }),
    );
    const project = await auditedStore.createProject({
      userId: USER_ID,
      name: "Audited",
    });
    const task = await auditedStore.createTask({
      userId: USER_ID,
      projectId: project.id,
      title: "Tracked task",
    });
    await auditedStore.updateTask(task.id, USER_ID, {
      title: "Tracked task v2",
    });

    await expect(
      auditedStore.transaction(async (tx) => {
        await tx.updateTask(task.id, USER_ID, { title: "Rolled back" });
        throw new Error("rollback audit");
      }),
    ).rejects.toThrow("rollback audit");

    const taskPage = await store.listMutations({
      userId: USER_ID,
      entityType: "task",
      entityId: task.id,
    });
    expect(taskPage.items.map((i) => i.action)).toEqual(["update", "create"]);

    const page1 = await store.listMutations({
      userId: USER_ID,
      tokenId: token.id,
      limit: 2,
    });
    expect(page1.items).toHaveLength(2);
    expect(page1.next_cursor).not.toBeNull();

    const page2 = await store.listMutations({
      userId: USER_ID,
      tokenId: token.id,
      limit: 2,
      cursor: page1.next_cursor ?? undefined,
    });
    expect(page2.items).toHaveLength(1);
    expect(page2.next_cursor).toBeNull();

    const revoked = await store.revokeApiToken(token.id, USER_ID);
    expect(revoked?.revoked_at).not.toBeNull();
    expect(await store.authenticateApiToken(tokenHash)).toBeNull();
    expect(await store.listApiTokens(USER_ID)).toHaveLength(0);
    expect(
      await store.listApiTokens(USER_ID, { includeRevoked: true }),
    ).toHaveLength(1);
  });
}

export function describeCrudContract(
  createStore: () => Promise<FacetStore> | FacetStore,
): void {
  describe("CRUD, Secondary Entities, Attachments & Audit", () => {
    let store: FacetStore;

    beforeEach(async () => {
      store = await createStore();
      await store.getOrCreateUser(USER_ID);
    });

    registerCrudEntityTests(() => store);
    registerAttachmentAndAuditTests(() => store);
  });
}
