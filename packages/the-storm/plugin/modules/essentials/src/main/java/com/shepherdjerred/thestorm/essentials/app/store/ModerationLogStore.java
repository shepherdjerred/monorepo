package com.shepherdjerred.thestorm.essentials.app.store;

import com.shepherdjerred.thestorm.essentials.domain.moderation.AuditEntry;
import com.shepherdjerred.thestorm.essentials.domain.moderation.LoggedEntry;
import com.shepherdjerred.thestorm.essentials.domain.moderation.PendingWarning;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/**
 * The append-only moderation audit log. A warning also waits for delivery until its player has seen
 * it.
 */
public interface ModerationLogStore {

  /** Appends {@code entry}. A warning starts out waiting for delivery. */
  CompletableFuture<Void> append(AuditEntry entry);

  /** Every entry, oldest first, for rebuilding standings at startup. */
  CompletableFuture<List<AuditEntry>> all();

  /** {@code target}'s newest {@code limit} entries, newest first, with warning delivery. */
  CompletableFuture<List<LoggedEntry>> history(UUID target, int limit);

  /** {@code target}'s newest {@code limit} entries other than warnings, newest first. */
  CompletableFuture<List<AuditEntry>> sanctions(UUID target, int limit);

  /**
   * Marks {@code target}'s undelivered warnings delivered at {@code at} and returns them, oldest
   * first. Claiming is atomic, so two deliveries never show the same warning twice.
   */
  CompletableFuture<List<PendingWarning>> claimWarnings(UUID target, Instant at);

  /** Returns claimed warnings that could not be shown to waiting for delivery. */
  CompletableFuture<Void> releaseWarnings(List<PendingWarning> warnings);
}
