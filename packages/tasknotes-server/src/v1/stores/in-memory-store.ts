import type {
  Filter,
  Label,
  Project,
  Reminder,
  Section,
  Task,
  VoiceNote,
} from "../../protocol/generated.ts";
import type {
  ApiTokenSummary,
  AuditContext,
  AuthenticatedApiToken,
  CreateApiTokenInput,
  ListMutationsFilter,
  MutationPage,
} from "../auth-types.ts";
import { recordTaskMutationMetric } from "../mappers.ts";
import type * as V1 from "../types.ts";
import * as remFlt from "./in-memory-reminders-filters.ts";
import * as sec from "./in-memory-secondary.ts";
import {
  buildInMemorySecondaryCtx,
  deleteInMemoryTimestamped,
  ensureInMemoryUser,
  mutateInMemoryWithAudit,
} from "./in-memory-store-core.ts";
import * as tasks from "./in-memory-tasks.ts";
import * as tokensAudit from "./in-memory-tokens-audit.ts";
import * as voiceNotes from "./in-memory-voice-notes.ts";

export class InMemoryFacetStore implements V1.FacetStore {
  private readonly state: tasks.InMemoryBackingState;
  private readonly auditContext: AuditContext | undefined;

  constructor(state?: tasks.InMemoryBackingState, auditContext?: AuditContext) {
    this.state = state ?? tasks.createEmptyBackingState();
    this.auditContext = auditContext;
  }

  private secondaryCtx(): sec.InMemorySecondaryCtx {
    return buildInMemorySecondaryCtx(this.state, this.auditContext);
  }

  getNow(): Date {
    return this.state.clock.now();
  }
  withAuditContext(ctx: AuditContext | undefined): V1.FacetStore {
    return new InMemoryFacetStore(this.state, ctx);
  }
  getAuditContext(): AuditContext | undefined {
    return this.auditContext;
  }
  transaction<T>(fn: (tx: V1.FacetStore) => Promise<T>): Promise<T> {
    return tasks.runWithInMemorySavepoint(this.state, () => fn(this));
  }
  runInSavepoint<T>(_name: string, fn: () => Promise<T>): Promise<T> {
    return tasks.runWithInMemorySavepoint(this.state, fn);
  }

  async getOrCreateUser(
    userId: string,
  ): Promise<{ id: string; email: string; name: string }> {
    const user = ensureInMemoryUser(this.state, userId);
    const hasInbox = [...this.state.projects.values()].some(
      (e) => e.userId === userId && e.value.is_inbox && !e.value.is_deleted,
    );
    if (!hasInbox) {
      await this.withAuditContext(undefined).createProject({
        userId,
        name: "Inbox",
        isInbox: true,
      });
    }
    return { id: user.id, email: user.email, name: user.name };
  }

  getSyncSequence(userId: string): Promise<bigint> {
    return Promise.resolve(this.state.users.get(userId)?.syncSequence ?? 0n);
  }

  getProcessedCommand(uuid: string): Promise<V1.ProcessedCommandRecord | null> {
    const found = this.state.processedCommands.get(uuid);
    return Promise.resolve(
      found === undefined
        ? null
        : { status: found.status, resultId: found.resultId },
    );
  }

  recordProcessedCommand(
    uuid: string,
    userId: string,
    status: string,
    resultId: string | null = null,
  ): Promise<void> {
    this.state.processedCommands.set(uuid, {
      uuid,
      userId,
      status,
      resultId,
      tokenId: this.auditContext?.tokenId ?? null,
      actorName: this.auditContext?.actorName ?? null,
      actorKind: this.auditContext?.actorKind ?? null,
    });
    return Promise.resolve();
  }

  createApiToken(data: CreateApiTokenInput): Promise<ApiTokenSummary> {
    ensureInMemoryUser(this.state, data.userId);
    return Promise.resolve(
      tokensAudit.createInMemoryApiToken(
        this.state.apiTokens,
        this.state.clock,
        data,
      ),
    );
  }
  listApiTokens(
    userId: string,
    options?: { includeRevoked?: boolean | undefined },
  ): Promise<ApiTokenSummary[]> {
    return Promise.resolve(
      tokensAudit.listInMemoryApiTokens(this.state.apiTokens, userId, options),
    );
  }
  revokeApiToken(id: string, userId: string): Promise<ApiTokenSummary | null> {
    return Promise.resolve(
      tokensAudit.revokeInMemoryApiToken(
        this.state.apiTokens,
        this.state.clock,
        id,
        userId,
      ),
    );
  }
  authenticateApiToken(
    tokenHash: string,
  ): Promise<AuthenticatedApiToken | null> {
    return Promise.resolve(
      tokensAudit.authenticateInMemoryApiToken(
        this.state.apiTokens,
        this.state.clock,
        tokenHash,
      ),
    );
  }
  listMutations(filter: ListMutationsFilter): Promise<MutationPage> {
    return Promise.resolve(
      tokensAudit.listInMemoryMutations(this.state.mutationEvents, filter),
    );
  }

  countActiveTasks(): Promise<number> {
    let count = 0;
    for (const entry of this.state.tasks.values()) {
      if (!entry.value.is_deleted) count += 1;
    }
    return Promise.resolve(count);
  }

  createTask(data: V1.CreateTaskInput): Promise<Task> {
    return Promise.resolve(tasks.createInMemoryTask(this.secondaryCtx(), data));
  }
  updateTask(
    id: string,
    userId: string,
    data: V1.UpdateTaskInput,
  ): Promise<Task | null> {
    return Promise.resolve(
      tasks.updateInMemoryTask(
        this.secondaryCtx(),
        this.state.attachments,
        id,
        { userId, data },
      ),
    );
  }
  completeTask(
    id: string,
    userId: string,
    completedAt?: Date,
  ): Promise<Task | null> {
    return Promise.resolve(
      tasks.completeInMemoryTask(
        this.secondaryCtx(),
        this.state.attachments,
        id,
        {
          userId,
          completedAt: completedAt ?? this.getNow(),
        },
      ),
    );
  }
  deleteTask(id: string, userId: string): Promise<boolean> {
    const deleted = deleteInMemoryTimestamped(this.state, this.auditContext, {
      map: this.state.tasks,
      id,
      userId,
      entityType: "task",
    });
    if (deleted) {
      this.state.metrics.enqueue(() => {
        recordTaskMutationMetric("deleted");
      });
    }
    return Promise.resolve(deleted);
  }
  getAttachment(
    taskId: string,
    commentId: string,
    userId: string,
  ): Promise<Uint8Array<ArrayBuffer> | null> {
    const task = this.state.tasks.get(taskId);
    return Promise.resolve(
      task?.userId === userId && !task.value.is_deleted
        ? (this.state.attachments.get(taskId)?.get(commentId) ?? null)
        : null,
    );
  }
  getTask(id: string, userId?: string): Promise<Task | null> {
    return Promise.resolve(
      tasks.getInMemoryTask(this.secondaryCtx(), id, userId),
    );
  }
  listTasks(filter: V1.ListTasksFilter): Promise<Task[]> {
    return Promise.resolve(
      tasks.listInMemoryTasks(this.secondaryCtx(), filter),
    );
  }

  createProject(data: V1.CreateProjectInput): Promise<Project> {
    return Promise.resolve(
      sec.createInMemoryProject(this.secondaryCtx(), data),
    );
  }
  updateProject(
    id: string,
    userId: string,
    data: V1.UpdateProjectInput,
  ): Promise<Project | null> {
    return Promise.resolve(
      sec.updateInMemoryProject(this.secondaryCtx(), id, userId, data),
    );
  }
  deleteProject(id: string, userId: string): Promise<boolean> {
    return Promise.resolve(
      deleteInMemoryTimestamped(this.state, this.auditContext, {
        map: this.state.projects,
        id,
        userId,
        entityType: "project",
      }),
    );
  }
  getProject(id: string, userId?: string): Promise<Project | null> {
    return Promise.resolve(
      sec.getInMemoryProject(this.secondaryCtx(), id, userId),
    );
  }
  listProjects(filter: V1.ListProjectsFilter): Promise<Project[]> {
    return Promise.resolve(
      sec.listInMemoryProjects(this.secondaryCtx(), filter),
    );
  }

  createSection(data: V1.CreateSectionInput): Promise<Section> {
    return Promise.resolve(
      sec.createInMemorySection(this.secondaryCtx(), data),
    );
  }
  updateSection(
    id: string,
    userId: string,
    data: V1.UpdateSectionInput,
  ): Promise<Section | null> {
    return Promise.resolve(
      sec.updateInMemorySection(this.secondaryCtx(), id, userId, data),
    );
  }
  deleteSection(id: string, userId: string): Promise<boolean> {
    return Promise.resolve(
      deleteInMemoryTimestamped(this.state, this.auditContext, {
        map: this.state.sections,
        id,
        userId,
        entityType: "section",
      }),
    );
  }
  getSection(id: string, userId?: string): Promise<Section | null> {
    return Promise.resolve(
      sec.getInMemorySection(this.secondaryCtx(), id, userId),
    );
  }
  listSections(filter: V1.ListSectionsFilter): Promise<Section[]> {
    return Promise.resolve(
      sec.listInMemorySections(this.secondaryCtx(), filter),
    );
  }

  createLabel(data: V1.CreateLabelInput): Promise<Label> {
    return Promise.resolve(sec.createInMemoryLabel(this.secondaryCtx(), data));
  }
  updateLabel(
    id: string,
    userId: string,
    data: V1.UpdateLabelInput,
  ): Promise<Label | null> {
    return Promise.resolve(
      sec.updateInMemoryLabel(this.secondaryCtx(), id, userId, data),
    );
  }
  deleteLabel(id: string, userId: string): Promise<boolean> {
    return Promise.resolve(
      sec.deleteInMemoryLabel(this.secondaryCtx(), id, userId),
    );
  }
  getLabel(id: string, userId?: string): Promise<Label | null> {
    return Promise.resolve(
      sec.getInMemoryLabel(this.secondaryCtx(), id, userId),
    );
  }
  listLabels(filter: V1.ListLabelsFilter): Promise<Label[]> {
    return Promise.resolve(sec.listInMemoryLabels(this.secondaryCtx(), filter));
  }

  createReminder(data: V1.CreateReminderInput): Promise<Reminder> {
    return Promise.resolve(
      remFlt.createInMemoryReminder(this.secondaryCtx(), data),
    );
  }
  updateReminder(
    id: string,
    userId: string,
    data: V1.UpdateReminderInput,
  ): Promise<Reminder | null> {
    return Promise.resolve(
      remFlt.updateInMemoryReminder(this.secondaryCtx(), id, userId, data),
    );
  }
  deleteReminder(id: string, userId: string): Promise<boolean> {
    return Promise.resolve(
      deleteInMemoryTimestamped(this.state, this.auditContext, {
        map: this.state.reminders,
        id,
        userId,
        entityType: "reminder",
      }),
    );
  }
  getReminder(id: string, userId?: string): Promise<Reminder | null> {
    return Promise.resolve(
      remFlt.getInMemoryReminder(this.secondaryCtx(), id, userId),
    );
  }
  listReminders(filter: V1.ListRemindersFilter): Promise<Reminder[]> {
    return Promise.resolve(
      remFlt.listInMemoryReminders(this.secondaryCtx(), filter),
    );
  }

  createFilter(data: V1.CreateFilterInput): Promise<Filter> {
    return Promise.resolve(
      remFlt.createInMemoryFilter(this.secondaryCtx(), data),
    );
  }
  updateFilter(
    id: string,
    userId: string,
    data: V1.UpdateFilterInput,
  ): Promise<Filter | null> {
    return Promise.resolve(
      remFlt.updateInMemoryFilter(this.secondaryCtx(), id, userId, data),
    );
  }
  deleteFilter(id: string, userId: string): Promise<boolean> {
    const updated = mutateInMemoryWithAudit(this.state, this.auditContext, {
      map: this.state.filters,
      id,
      userId,
      entityType: "filter",
      resolveAction: () => "delete",
      mutate: (flt) => {
        flt.is_deleted = true;
      },
    });
    return Promise.resolve(updated !== null);
  }
  getFilter(id: string, userId?: string): Promise<Filter | null> {
    return Promise.resolve(
      remFlt.getInMemoryFilter(this.secondaryCtx(), id, userId),
    );
  }
  listFilters(filter: V1.ListFiltersFilter): Promise<Filter[]> {
    return Promise.resolve(
      remFlt.listInMemoryFilters(this.secondaryCtx(), filter),
    );
  }

  createVoiceNote(
    data: V1.CreateVoiceNoteInput,
  ): Promise<V1.CreateVoiceNoteResult> {
    return Promise.resolve(
      voiceNotes.createInMemoryVoiceNote(
        this.secondaryCtx(),
        this.state.voiceNoteAudio,
        data,
      ),
    );
  }
  updateVoiceNote(
    id: string,
    userId: string,
    data: V1.UpdateVoiceNoteInput,
  ): Promise<VoiceNote | null> {
    return Promise.resolve(
      voiceNotes.updateInMemoryVoiceNote(this.secondaryCtx(), id, userId, data),
    );
  }
  deleteVoiceNote(id: string, userId: string): Promise<boolean> {
    return Promise.resolve(
      deleteInMemoryTimestamped(this.state, this.auditContext, {
        map: this.state.voiceNotes,
        id,
        userId,
        entityType: "voice_note",
      }),
    );
  }
  getVoiceNote(id: string, userId?: string): Promise<VoiceNote | null> {
    return Promise.resolve(
      voiceNotes.getInMemoryVoiceNote(this.secondaryCtx(), id, userId),
    );
  }
  listVoiceNotes(filter: V1.ListVoiceNotesFilter): Promise<VoiceNote[]> {
    return Promise.resolve(
      voiceNotes.listInMemoryVoiceNotes(this.secondaryCtx(), filter),
    );
  }
  getVoiceNoteAudio(
    id: string,
    userId: string,
  ): Promise<V1.VoiceNoteAudio | null> {
    return Promise.resolve(
      voiceNotes.getInMemoryVoiceNoteAudio(
        this.secondaryCtx(),
        this.state.voiceNoteAudio,
        id,
        userId,
      ),
    );
  }
  listPendingVoiceNoteIds(): Promise<V1.PendingVoiceNoteRef[]> {
    return Promise.resolve(
      voiceNotes.listPendingInMemoryVoiceNoteIds(this.secondaryCtx()),
    );
  }
  promoteVoiceNoteSuggestedTask(
    voiceNoteId: string,
    suggestedTaskId: string,
    userId: string,
  ): Promise<V1.PromoteVoiceNoteSuggestedTaskResult> {
    return tasks.runWithInMemorySavepoint(this.state, () =>
      Promise.resolve(
        voiceNotes.promoteInMemoryVoiceNoteSuggestedTask(
          this.secondaryCtx(),
          voiceNoteId,
          suggestedTaskId,
          userId,
        ),
      ),
    );
  }
  dismissVoiceNoteSuggestedTask(
    voiceNoteId: string,
    suggestedTaskId: string,
    userId: string,
  ): Promise<VoiceNote> {
    return tasks.runWithInMemorySavepoint(this.state, () =>
      Promise.resolve(
        voiceNotes.dismissInMemoryVoiceNoteSuggestedTask(
          this.secondaryCtx(),
          voiceNoteId,
          suggestedTaskId,
          userId,
        ),
      ),
    );
  }
}
