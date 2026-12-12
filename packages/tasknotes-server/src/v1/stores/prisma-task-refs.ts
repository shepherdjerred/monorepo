import { EntityNotFoundError } from "../types.ts";

const PARENT_PROJECT_INVARIANT_ERROR =
  "The moved task and its parent must share a project and cannot form a cycle.";

export type PrismaTaskRefsDb = {
  project: {
    findFirst: (args: {
      where: { id: string; userId: string };
      select: { id: true };
    }) => PromiseLike<{ id: string } | null>;
  };
  section: {
    findFirst: (args: {
      where: { id: string; userId: string };
      select: { id: true; projectId: true };
    }) => PromiseLike<{ id: string; projectId: string } | null>;
  };
  task: {
    findFirst: (args: {
      where: {
        id?: string;
        userId: string;
        parentId?: string;
        isDeleted: boolean;
        projectId?: { not: string };
      };
      select: { id: true; projectId: true; parentId: true };
    }) => PromiseLike<{
      id: string;
      projectId: string;
      parentId: string | null;
    } | null>;
  };
};

async function validatePrismaParentChain(
  prisma: PrismaTaskRefsDb,
  userId: string,
  options: {
    taskId: string | undefined;
    effectiveProjectId: string | undefined;
    effectiveParentId: string;
  },
): Promise<void> {
  const seen = new Set<string>(
    options.taskId === undefined ? [] : [options.taskId],
  );
  let cursor: string | null = options.effectiveParentId;
  while (cursor !== null && cursor !== "") {
    if (seen.has(cursor)) {
      throw new TypeError(PARENT_PROJECT_INVARIANT_ERROR);
    }
    seen.add(cursor);
    const parent: {
      id: string;
      projectId: string;
      parentId: string | null;
    } | null = await prisma.task.findFirst({
      where: { id: cursor, userId, isDeleted: false },
      select: { id: true, projectId: true, parentId: true },
    });
    if (
      parent === null ||
      (options.effectiveProjectId !== undefined &&
        parent.projectId !== options.effectiveProjectId)
    ) {
      throw new TypeError(PARENT_PROJECT_INVARIANT_ERROR);
    }
    cursor = parent.parentId;
  }
}

async function validatePrismaNoCrossProjectChildren(
  prisma: PrismaTaskRefsDb,
  userId: string,
  taskId: string,
  newProjectId: string,
): Promise<void> {
  const mismatchedChild = await prisma.task.findFirst({
    where: {
      userId,
      parentId: taskId,
      isDeleted: false,
      projectId: { not: newProjectId },
    },
    select: { id: true, projectId: true, parentId: true },
  });
  if (mismatchedChild !== null) {
    throw new TypeError(PARENT_PROJECT_INVARIANT_ERROR);
  }
}

async function validatePrismaTaskHierarchy(
  prisma: PrismaTaskRefsDb,
  userId: string,
  refs: {
    taskId?: string | undefined;
    projectId: string | undefined;
    parentId?: string | null | undefined;
    currentProjectId?: string | undefined;
    currentParentId?: string | null | undefined;
  },
): Promise<void> {
  const effectiveProjectId = refs.projectId ?? refs.currentProjectId;
  const effectiveParentId =
    refs.parentId === undefined ? refs.currentParentId : refs.parentId;

  if (
    effectiveParentId !== undefined &&
    effectiveParentId !== null &&
    effectiveParentId !== ""
  ) {
    await validatePrismaParentChain(prisma, userId, {
      taskId: refs.taskId,
      effectiveProjectId,
      effectiveParentId,
    });
  }

  if (
    refs.taskId !== undefined &&
    refs.projectId !== undefined &&
    refs.projectId !== refs.currentProjectId
  ) {
    await validatePrismaNoCrossProjectChildren(
      prisma,
      userId,
      refs.taskId,
      refs.projectId,
    );
  }
}

export async function validatePrismaTaskRefs(
  prisma: PrismaTaskRefsDb,
  userId: string,
  refs: {
    taskId?: string | undefined;
    projectId: string | undefined;
    sectionId: string | null | undefined;
    parentId?: string | null | undefined;
    currentProjectId?: string | undefined;
    currentSectionId?: string | null | undefined;
    currentParentId?: string | null | undefined;
    skipHierarchyCheck?: boolean | undefined;
  },
): Promise<void> {
  if (
    refs.projectId === undefined &&
    refs.sectionId === undefined &&
    refs.parentId === undefined
  ) {
    return;
  }
  if (refs.projectId !== undefined) {
    const found = await prisma.project.findFirst({
      where: { id: refs.projectId, userId },
      select: { id: true },
    });
    if (found === null) {
      throw new EntityNotFoundError("Project", refs.projectId);
    }
  }
  const effectiveProjectId = refs.projectId ?? refs.currentProjectId;
  const effectiveSectionId =
    refs.sectionId === undefined ? refs.currentSectionId : refs.sectionId;
  if (
    effectiveSectionId !== undefined &&
    effectiveSectionId !== null &&
    effectiveSectionId !== ""
  ) {
    const sec = await prisma.section.findFirst({
      where: { id: effectiveSectionId, userId },
      select: { id: true, projectId: true },
    });
    if (sec === null) {
      throw new EntityNotFoundError("Section", effectiveSectionId);
    }
    if (
      effectiveProjectId !== undefined &&
      sec.projectId !== effectiveProjectId
    ) {
      throw new TypeError(
        "The destination section must belong to the destination project.",
      );
    }
  }
  if (
    refs.skipHierarchyCheck !== true &&
    (refs.projectId !== undefined || refs.parentId !== undefined)
  ) {
    await validatePrismaTaskHierarchy(prisma, userId, refs);
  }
}
