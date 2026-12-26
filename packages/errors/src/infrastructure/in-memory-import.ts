import type { InMemoryStore } from "#infrastructure/in-memory-store.ts";
import { shouldPreferCandidateIssueForFingerprint } from "#infrastructure/repository-helpers.ts";
import type { ImportedEventInput } from "#infrastructure/repository-types.ts";

export function insertInMemoryImportedEvent(
  store: InMemoryStore,
  input: ImportedEventInput,
): { readonly inserted: boolean; readonly fingerprintRegistered: boolean } {
  const dedupeKey = `${String(input.projectId)}:${input.eventId}`;
  const inserted = !store.eventKeyIndex.has(dedupeKey);
  if (inserted) {
    store.events.set(input.id, {
      id: input.id,
      eventId: input.eventId,
      issueId: input.issueId,
      projectId: input.projectId,
      timestamp: input.timestamp,
      ingestedAt: input.ingestedAt,
      release: input.release,
      environment: input.environment,
      platform: input.platform,
      level: input.level,
      transaction: input.transaction,
      data: structuredClone(input.data),
      stacktraceMd: input.stacktraceMd,
    });
    store.eventKeyIndex.set(dedupeKey, input.id);
  }

  const targetIssue = store.issues.get(input.issueId);
  if (targetIssue === undefined) {
    return { inserted, fingerprintRegistered: false };
  }
  const fpKey = `${String(input.projectId)}:${input.computedFingerprint}`;
  const existingFp = store.fingerprints.get(fpKey);
  let fingerprintRegistered = false;
  if (existingFp === undefined) {
    store.fingerprints.set(fpKey, {
      projectId: input.projectId,
      fingerprint: input.computedFingerprint,
      issueId: targetIssue.id,
      createdAt: store.urls.now(),
    });
    fingerprintRegistered = true;
  } else if (existingFp.issueId !== targetIssue.id) {
    const currentOwner = store.issues.get(existingFp.issueId);
    if (
      currentOwner === undefined ||
      shouldPreferCandidateIssueForFingerprint(targetIssue, currentOwner)
    ) {
      store.fingerprints.set(fpKey, {
        projectId: input.projectId,
        fingerprint: input.computedFingerprint,
        issueId: targetIssue.id,
        createdAt: existingFp.createdAt,
      });
      fingerprintRegistered = true;
    }
  }
  return { inserted, fingerprintRegistered };
}
