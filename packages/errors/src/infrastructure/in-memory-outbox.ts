import type { InMemoryStore } from "#infrastructure/in-memory-store.ts";
import type { ClaimedOutboxNotification } from "#infrastructure/repository-types.ts";

export function completeInMemoryOutbox(
  store: InMemoryStore,
  id: string,
  sentAt?: Date,
): void {
  const existing = store.outbox.get(id);
  if (existing !== undefined) {
    store.outbox.set(id, {
      ...existing,
      sentAt: sentAt ?? store.urls.now(),
      lastError: null,
      attempts: existing.attempts + 1,
    });
  }
}

export function failInMemoryOutbox(
  store: InMemoryStore,
  id: string,
  errorMessage: string,
  nextAttemptAt: Date,
): void {
  const existing = store.outbox.get(id);
  if (existing !== undefined) {
    store.outbox.set(id, {
      ...existing,
      attempts: existing.attempts + 1,
      lastError: errorMessage,
      nextAttemptAt,
    });
  }
}

export function claimInMemoryOutbox(
  store: InMemoryStore,
  limit: number,
  currentNow: Date,
): ClaimedOutboxNotification[] {
  const due = [...store.outbox.values()]
    .filter(
      (row) =>
        row.sentAt === null &&
        row.nextAttemptAt.getTime() <= currentNow.getTime(),
    )
    .sort((a, b) => a.nextAttemptAt.getTime() - b.nextAttemptAt.getTime())
    .slice(0, limit);

  const claimed: ClaimedOutboxNotification[] = [];
  for (const row of due) {
    store.outbox.set(row.id, {
      ...row,
      nextAttemptAt: new Date(currentNow.getTime() + 60_000),
    });
    const issue = store.issues.get(row.issueId);
    const project =
      issue === undefined ? undefined : store.projects.get(issue.projectId);
    if (issue !== undefined && project !== undefined) {
      const evt = [...store.events.values()].find(
        (e) => e.projectId === project.id && e.eventId === row.eventId,
      );
      claimed.push({
        id: row.id,
        issueId: row.issueId,
        eventId: row.eventId,
        kind: row.kind,
        messageId: row.messageId,
        attempts: row.attempts,
        projectSlug: project.slug,
        projectName: project.name,
        issueType: issue.type,
        issueValue: issue.value,
        transaction: issue.transaction,
        release: evt?.release ?? issue.lastRelease,
        environment: evt?.environment ?? null,
        stacktraceMd: evt?.stacktraceMd ?? "",
      });
    }
  }
  return claimed;
}
