package com.shepherdjerred.thestorm.settings.app;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.players.AccessSupport.Account;
import com.shepherdjerred.thestorm.core.players.AccessSupport.Area;
import com.shepherdjerred.thestorm.core.players.AccessSupport.Change;
import com.shepherdjerred.thestorm.core.players.AccessSupport.Operation;
import com.shepherdjerred.thestorm.core.players.AccessSupport.Plan;
import com.shepherdjerred.thestorm.core.players.AccessSupport.Snapshot;
import com.shepherdjerred.thestorm.core.players.AccessSupport.Target;
import com.shepherdjerred.thestorm.settings.app.AccessDesk.History;
import com.shepherdjerred.thestorm.settings.app.AccessDesk.Outcome;
import com.shepherdjerred.thestorm.settings.app.AccessDesk.Receipt;
import com.shepherdjerred.thestorm.settings.app.AccessDesk.Request;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.random.RandomGenerator;
import org.junit.jupiter.api.Test;

final class AccessDeskTest {
  private final UUID actor = UUID.randomUUID();
  private final Target target =
      new Target(
          Area.CLAIM, UUID.randomUUID(), new Account(UUID.randomUUID(), "Frog"), "world.8.6");
  private final Request request = new Request(actor, "Zara", "case 428", Operation.REVOKE);
  private final Journal journal = new Journal();
  private Instant now = Instant.EPOCH;
  private final AccessDesk desk =
      new AccessDesk(() -> now, RandomGenerator.getDefault(), Runnable::run, journal);
  private int revision;
  private boolean allowed = true;

  @Test
  void permissionAndScopeAreRecheckedAfterTheAuditStarts() {
    var review = preview();
    var saving = desk.confirm(actor, review, ignored -> allowed);
    assertThat(revision).isZero();
    allowed = false;
    journal.begin.complete(null);
    assertThat(saving).isCompletedWithValue(Outcome.STALE);
    assertThat(journal.outcome).isEqualTo(Outcome.STALE);
    allowed = true;
    assertThat(desk.confirm(actor, review, ignored -> true)).isCompletedWithValue(Outcome.STALE);
    var second = preview();
    revision++;
    assertThat(desk.confirm(actor, second, ignored -> true)).isCompletedWithValue(Outcome.STALE);
    assertThat(revision).isEqualTo(1);
  }

  @Test
  void wrongActorExpiredReviewAndCancelNeverReachTheWriter() {
    var review = preview();
    assertThat(desk.confirm(UUID.randomUUID(), review, ignored -> true))
        .isCompletedWithValue(Outcome.STALE);
    desk.cancel(actor, review);
    assertThat(desk.confirm(actor, review, ignored -> true)).isCompletedWithValue(Outcome.STALE);
    var next = preview();
    now = now.plusSeconds(121);
    assertThat(desk.confirm(actor, next, ignored -> true)).isCompletedWithValue(Outcome.STALE);
    assertThat(journal.started).isFalse();
    assertThat(revision).isZero();
  }

  @Test
  void undoNeedsSameActorAreaAndExactPublishedSnapshot() {
    journal.begin.complete(null);
    var review = preview();
    assertThat(desk.confirm(actor, review, ignored -> true)).isCompletedWithValue(Outcome.SAVED);
    assertThat(desk.undo(UUID.randomUUID(), review, "repair", area -> true)).isEmpty();
    assertThat(desk.undo(actor, review, "repair", area -> area == Area.LOCK)).isEmpty();
    var undo = desk.undo(actor, review, "repair", area -> area == Area.CLAIM).orElseThrow();
    revision++;
    assertThat(desk.confirm(actor, undo.id(), ignored -> true)).isCompletedWithValue(Outcome.STALE);
    assertThat(revision).isEqualTo(2);
    assertThat(desk.undo(actor, review, "repair", area -> true)).isEmpty();
  }

  @Test
  void failedIntentWriteStopsTheChange() {
    journal.begin.completeExceptionally(new IllegalStateException("database unavailable"));
    assertThat(desk.confirm(actor, preview(), ignored -> true)).isCompletedExceptionally();
    assertThat(revision).isZero();
  }

  @Test
  void failedFinishLeavesPendingWithoutReplayingThePublishedChange() {
    journal.begin.complete(null);
    journal.failFinish = true;
    var id = preview();
    assertThat(desk.confirm(actor, id, ignored -> true)).isCompletedExceptionally();
    assertThat(journal.outcome).isEqualTo(Outcome.PENDING);
    assertThat(desk.confirm(actor, id, ignored -> true)).isCompletedWithValue(Outcome.STALE);
    assertThat(revision).isEqualTo(1);
  }

  @Test
  void aNewSessionNeverRebuildsUndoFromReceiptText() {
    journal.begin.complete(null);
    var id = preview();
    assertThat(desk.confirm(actor, id, ignored -> true)).isCompletedWithValue(Outcome.SAVED);
    assertThat(desk.undo(actor, id, "repair", area -> true)).isPresent();
    var restarted = new AccessDesk(() -> now, RandomGenerator.getDefault(), Runnable::run, journal);
    assertThat(restarted.undo(actor, id, "repair", area -> true)).isEmpty();
    assertThat(restarted.confirm(actor, id, ignored -> true)).isCompletedWithValue(Outcome.STALE);
    assertThat(revision).isEqualTo(1);
  }

  @Test
  void extensionsKeepTheOriginalGrantAndRejectPermanentOrExpiredRights() {
    var extend =
        new com.shepherdjerred.thestorm.core.players.AccessSupport.Intent(Operation.EXTEND, now);
    var prior = now.plusSeconds(3600);
    assertThat(extend.until(true, Optional.of(prior)))
        .contains(prior.plus(java.time.Duration.ofDays(1)));
    assertThat(extend.until(true, Optional.empty())).isEmpty();
    assertThat(extend.until(true, Optional.of(now))).isEmpty();
    assertThat(extend.until(false, Optional.of(prior))).isEmpty();
    var issue =
        new com.shepherdjerred.thestorm.core.players.AccessSupport.Intent(Operation.GRANT, now);
    assertThat(issue.until(true, Optional.of(prior))).isEmpty();
    assertThat(issue.until(false, Optional.empty()))
        .contains(now.plus(java.time.Duration.ofDays(1)));
  }

  private UUID preview() {
    return desk.preview(
            request,
            () ->
                Optional.of(
                    new Plan(
                        scope("direct", "town"),
                        Optional.of(this::save),
                        Optional.of(() ->
                            Optional.of(
                                new Plan(
                                    scope("town", "direct"),
                                    Optional.of(this::save),
                                    Optional.empty()))))))
        .orElseThrow()
        .id();
  }

  private CompletableFuture<Boolean> save() {
    revision++;
    return CompletableFuture.completedFuture(true);
  }

  private Snapshot scope(String before, String after) {
    return new Snapshot(target, "Birch Bay", new Change(before, after), revision);
  }

  private static final class Journal implements AccessDesk.Journal {
    private final CompletableFuture<Void> begin = new CompletableFuture<>();
    private boolean started;
    private boolean failFinish;
    private Outcome outcome = Outcome.PENDING;

    @Override
    public CompletableFuture<Void> start(Receipt receipt) {
      started = true;
      return begin;
    }

    @Override
    public CompletableFuture<Void> finish(Receipt receipt, Outcome result) {
      if (failFinish)
        return CompletableFuture.failedFuture(new IllegalStateException("could not finish"));
      outcome = result;
      return CompletableFuture.completedFuture(null);
    }

    @Override
    public CompletableFuture<List<History>> history(UUID owner, Area area) {
      return CompletableFuture.completedFuture(List.of());
    }
  }
}
