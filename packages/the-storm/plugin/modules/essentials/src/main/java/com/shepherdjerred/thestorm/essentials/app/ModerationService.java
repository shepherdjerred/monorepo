package com.shepherdjerred.thestorm.essentials.app;

import static java.util.Comparator.comparing;

import com.shepherdjerred.thestorm.essentials.app.store.ModerationLogStore;
import com.shepherdjerred.thestorm.essentials.domain.moderation.AuditEntry;
import com.shepherdjerred.thestorm.essentials.domain.moderation.Ban;
import com.shepherdjerred.thestorm.essentials.domain.moderation.LoggedEntry;
import com.shepherdjerred.thestorm.essentials.domain.moderation.PendingWarning;
import com.shepherdjerred.thestorm.essentials.domain.moderation.Standing;
import java.time.InstantSource;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Supplier;

/**
 * Kicks, bans and warnings. Every action is appended to the audit log first; only once the append
 * succeeds does the in-memory standing change, so memory never claims a ban the log lost. Standings
 * are replayed from the log when the module starts, so the login check never touches the database.
 *
 * <p>Warnings are for staff and the warned player only: they change no standing, and {@link
 * #historyView} leaves them out, so the agent module never reads them and nothing escalates from
 * them automatically.
 */
public final class ModerationService {

  private final ModerationLogStore log;
  private final InstantSource time;
  private final Map<UUID, Standing> standings = new ConcurrentHashMap<>();
  private final CompletableFuture<Void> loaded;
  private CompletableFuture<Void> tail;
  private volatile boolean ready;

  private ModerationService(ModerationLogStore log, InstantSource time) {
    this.log = log;
    this.time = time;
    this.loaded =
        log.all()
            .thenAccept(entries -> {
              entries.forEach(this::apply);
              ready = true;
            });
    this.tail = loaded;
  }

  /**
   * A ban in force.
   *
   * @param player the banned player
   * @param ban the ban
   */
  public record ActiveBan(UUID player, Ban ban) {}

  /** Starts replaying every standing from {@code log}; see {@link #loaded()}. */
  public static ModerationService load(ModerationLogStore log, InstantSource time) {
    return new ModerationService(log, time);
  }

  /** Completes once the audit log has been replayed. */
  public CompletableFuture<Void> loaded() {
    return loaded;
  }

  /** Whether login checks can safely read the complete in-memory ban list. */
  public boolean ready() {
    return ready;
  }

  /** Checks the in-memory ban list without waiting for storage. Requires {@link #ready()}. */
  public Optional<Ban> activeBanNow(UUID player) {
    if (!ready) {
      throw new IllegalStateException("ban list has not loaded");
    }
    return standings.getOrDefault(player, Standing.CLEAN).activeBan(time.instant());
  }

  /** An app-layer view of ban standing, including permanent bans. */
  public record BanStatus(boolean active, Optional<java.time.Instant> expiresAt) {}

  public BanStatus banStatusNow(UUID player) {
    var ban = activeBanNow(player);
    return new BanStatus(ban.isPresent(), ban.flatMap(Ban::expiresAt));
  }

  /**
   * Appends {@code entry} to the log once it has loaded, then applies it in memory. Fails if the
   * append fails, and then nothing changes.
   */
  public synchronized CompletableFuture<Void> record(AuditEntry entry) {
    tail = continueIfReady().thenCompose(ignored -> log.append(entry)).thenRun(() -> apply(entry));
    return tail;
  }

  /** Runs an account reset and rebuilds all affected standings from the retained journal. */
  public synchronized CompletableFuture<Void> reset(Supplier<CompletableFuture<Void>> reset) {
    tail =
        continueIfReady()
            .thenCompose(ignored -> {
              ready = false;
              return reset
                  .get()
                  .thenCompose(done -> log.all())
                  .thenAccept(entries -> {
                    standings.clear();
                    entries.forEach(this::apply);
                    ready = true;
                  });
            });
    return tail;
  }

  private CompletableFuture<Void> continueIfReady() {
    return tail.handle((done, failure) -> {
      if (failure != null && !ready) throw new CompletionException(failure);
      return (Void) null;
    });
  }

  /** The ban in force on {@code player} once the log has loaded. For the login check. */
  public CompletableFuture<Optional<Ban>> activeBan(UUID player) {
    return loaded.thenApply(
        ready -> standings.getOrDefault(player, Standing.CLEAN).activeBan(time.instant()));
  }

  /** Every ban in force once the log has loaded, newest first. For {@code /banlist}. */
  public CompletableFuture<List<ActiveBan>> activeBans() {
    return loaded.thenApply(ready -> {
      var now = time.instant();
      return standings.entrySet().stream()
          .flatMap(entry ->
              entry.getValue().activeBan(now).stream()
                  .map(ban -> new ActiveBan(entry.getKey(), ban)))
          .sorted(comparing((ActiveBan active) -> active.ban().at()).reversed())
          .toList();
    });
  }

  /** {@code player}'s newest {@code limit} audit entries, newest first. For {@code /history}. */
  public CompletableFuture<List<LoggedEntry>> history(UUID player, int limit) {
    return log.history(player, limit);
  }

  /**
   * A boundary-safe view of {@code player}'s newest kicks and bans, newest first. Warnings are left
   * out: other modules, the agent's triage among them, never see or act on them.
   */
  public CompletableFuture<List<ModerationHistory>> historyView(UUID player, int limit) {
    return log.sanctions(player, limit)
        .thenApply(entries ->
            entries.stream()
                .map(entry ->
                    new ModerationHistory(
                        entry.action().id(),
                        entry.actor().uuid(),
                        entry.actor().name(),
                        entry.reason(),
                        entry.at(),
                        entry.expiresAt()))
                .toList());
  }

  /**
   * Claims {@code player}'s warnings that are still waiting to be shown, oldest first. Each is
   * claimed once; {@link #releaseWarnings} puts back any that could not be shown.
   */
  public CompletableFuture<List<PendingWarning>> claimWarnings(UUID player) {
    return log.claimWarnings(player, time.instant());
  }

  /** Puts claimed {@code warnings} back to wait for their player's next join. */
  public CompletableFuture<Void> releaseWarnings(List<PendingWarning> warnings) {
    return log.releaseWarnings(warnings);
  }

  /** Evicts a reset account's replayed standing. */
  public void forget(UUID player) {
    standings.remove(player);
  }

  private void apply(AuditEntry entry) {
    standings.compute(
        entry.target(), (id, old) -> (old == null ? Standing.CLEAN : old).apply(entry));
  }
}
