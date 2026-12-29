package com.shepherdjerred.thestorm.friends.app;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.players.FriendAccess;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.friends.app.FriendService.Action;
import com.shepherdjerred.thestorm.friends.domain.FriendChange;
import com.shepherdjerred.thestorm.friends.domain.FriendProblem;
import com.shepherdjerred.thestorm.friends.domain.FriendSettings;
import com.shepherdjerred.thestorm.friends.domain.FriendsConfig;
import java.time.Instant;
import java.time.InstantSource;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.random.RandomGenerator;
import org.junit.jupiter.api.Test;

/** Both sides review, commits publish atomically and a failed save reloads stored state. */
final class FriendServiceTest {

  private static final Instant NOW = Instant.parse("2026-12-09T12:00:00Z");

  private final UUID alice = UUID.randomUUID();
  private final UUID bob = UUID.randomUUID();
  private final FakeStore store = new FakeStore();
  private final List<Throwable> reloadFailures = new ArrayList<>();
  private final Map<UUID, FriendAccess.Impact> impacts = new java.util.HashMap<>();
  private final FriendBook book = new FriendBook();
  private final FriendService service =
      new FriendService(
          book,
          store,
          new FriendService.Dependencies(
              new FriendsConfig(10, 10),
              new FriendService.Execution(
                  InstantSource.fixed(NOW),
                  Runnable::run,
                  reloadFailures::add,
                  RandomGenerator.getDefault()),
              (owner, other) ->
                  Optional.of(impacts.getOrDefault(owner, new FriendAccess.Impact(List.of()))),
              (actor, other) -> false));

  @Test
  void aChangeOnlyAppliesAfterItIsSaved() {
    var outcome = ok(confirmed(alice, bob, Action.ADD));

    assertThat(book.requested(alice, bob)).isFalse();
    assertThat(outcome.saved()).isNotDone();
    store.pendingSaves.getFirst().complete(null);
    assertThat(outcome.saved()).isCompleted();
    assertThat(book.requested(alice, bob)).isTrue();
    assertThat(store.saved).containsExactly(outcome.change());
  }

  @Test
  void aFailedSaveReloadsStoredStateAndRefusesChangesMeanwhile() {
    var outcome = ok(confirmed(alice, bob, Action.ADD));
    store.pendingSaves.getFirst().completeExceptionally(new IllegalStateException("disk full"));

    assertThat(service.reloading()).isTrue();
    assertThat(err(confirmed(bob, alice, Action.ACCEPT))).isEqualTo(new FriendProblem.Busy());
    assertThat(service.tpaAuto(bob, true).isOk()).isFalse();

    store.pendingLoad.complete(
        new FriendsSnapshot(List.of(), List.of(), Map.of(bob, new FriendSettings(false, false))));

    assertThat(service.reloading()).isFalse();
    assertThat(book.requested(alice, bob)).as("the unsaved request is gone").isFalse();
    assertThat(book.settings(bob)).isEqualTo(new FriendSettings(false, false));
    assertThat(outcome.saved()).isCompletedExceptionally();
    assertThat(reloadFailures).isEmpty();
  }

  @Test
  void settingsChangeOneSwitchAtATime() {
    assertThat(book.settings(alice)).isEqualTo(FriendSettings.DEFAULT);
    assertThat(book.autoAcceptsTeleportFrom(alice, bob)).isFalse();

    assertThat(service.tpaAuto(alice, true).isOk()).isTrue();
    assertThat(service.notifyOnline(alice, false).isOk()).isTrue();

    assertThat(book.settings(alice)).isEqualTo(new FriendSettings(false, true));
    assertThat(book.autoAcceptsTeleportFrom(alice, bob))
        .as("auto-accept needs a friendship as well as the switch")
        .isFalse();
    ok(confirmed(alice, bob, Action.ADD));
    store.pendingSaves.getLast().complete(null);
    ok(confirmed(bob, alice, Action.ACCEPT));
    assertThat(book.areFriends(alice, bob)).isFalse();
    assertThat(book.autoAcceptsTeleportFrom(alice, bob)).isFalse();
    store.pendingSaves.getLast().complete(null);
    assertThat(book.autoAcceptsTeleportFrom(alice, bob)).isTrue();
    assertThat(book.autoAcceptsTeleportFrom(bob, alice))
        .as("only the target's own switch counts")
        .isFalse();
  }

  @Test
  void sameCountDifferentPlaceRequiresSenderRenewalAndFreshRecipientReview() {
    impacts.put(alice, home(3));
    ok(confirmed(alice, bob, Action.ADD));
    store.pendingSaves.getLast().complete(null);
    var shown = accepted(service.review(bob, alice, Action.ACCEPT));
    impacts.put(alice, home(4));
    assertThat(err(service.confirm(bob, shown.code())))
        .isInstanceOf(FriendProblem.SenderReview.class);
    assertThat(err(service.confirm(bob, shown.code()))).isInstanceOf(FriendProblem.Stale.class);
    assertThat(err(confirmed(bob, alice, Action.ADD)))
        .isInstanceOf(FriendProblem.SenderReview.class);
    ok(confirmed(alice, bob, Action.ADD));
    store.pendingSaves.getLast().complete(null);
    impacts.put(bob, home(7));
    var current = accepted(service.review(bob, alice, Action.ADD));
    impacts.put(bob, home(8));
    assertThat(err(service.confirm(bob, current.code()))).isInstanceOf(FriendProblem.Stale.class);
    assertThat(book.areFriends(alice, bob)).isFalse();
    var success = ok(confirmed(bob, alice, Action.ACCEPT));
    store.pendingSaves.getLast().complete(null);
    var pair = ((FriendChange.Befriended) success.change()).friendship();
    assertThat(List.of(pair.lowConsent(), pair.highConsent()))
        .containsExactlyInAnyOrder(home(4).fingerprint(false), home(8).fingerprint(false));
  }

  @Test
  void oldRequestNeedsSenderAndAFailedAcceptanceCannotGrantAccess() {
    var snapshot =
        new FriendsSnapshot(
            List.of(),
            List.of(new com.shepherdjerred.thestorm.friends.domain.FriendRequest(alice, bob, NOW)),
            Map.of());
    book.reload(snapshot);
    assertThat(err(confirmed(bob, alice, Action.ACCEPT)))
        .isInstanceOf(FriendProblem.SenderReview.class);
    ok(confirmed(alice, bob, Action.ADD));
    store.pendingSaves.getLast().complete(null);
    var acceptance = ok(confirmed(bob, alice, Action.ACCEPT));
    store.pendingSaves.getLast().completeExceptionally(new IllegalStateException("full"));
    assertThat(book.areFriends(alice, bob)).isFalse();
    store.pendingLoad.complete(snapshot);
    assertThat(acceptance.saved()).isCompletedExceptionally();
    assertThat(book.areFriends(alice, bob)).isFalse();
  }

  private static FriendAccess.Impact home(int x) {
    return new FriendAccess.Impact(
        List.of(
            new FriendAccess.Effect(
                new FriendAccess.Scope(FriendAccess.Area.HOME, new UUID(0, 1), "Birch Bay"),
                new FriendAccess.Position("world", x, 0, 7),
                FriendAccess.Capability.BREAK,
                FriendAccess.Basis.FRIEND)));
  }

  private static FriendService.Review accepted(Result<FriendService.Review, FriendProblem> result) {
    return result.fold(
        review -> review,
        error -> {
          throw new AssertionError(error);
        });
  }

  private Result<FriendService.Outcome, FriendProblem> confirmed(
      UUID actor, UUID other, Action action) {
    return service
        .review(actor, other, action)
        .flatMap(review -> service.confirm(actor, review.code()));
  }

  private static FriendService.Outcome ok(Result<FriendService.Outcome, FriendProblem> result) {
    return switch (result) {
      case Result.Ok<FriendService.Outcome, FriendProblem>(var value) -> value;
      case Result.Err<FriendService.Outcome, FriendProblem>(var problem) ->
          throw new AssertionError("refused: " + problem);
    };
  }

  private static FriendProblem err(Result<FriendService.Outcome, FriendProblem> result) {
    return switch (result) {
      case Result.Ok<FriendService.Outcome, FriendProblem>(var value) ->
          throw new AssertionError("accepted: " + value);
      case Result.Err<FriendService.Outcome, FriendProblem>(var problem) -> problem;
    };
  }

  /** Saves wait until a test completes them; settings save at once. */
  private static final class FakeStore implements FriendsStore {
    final List<CompletableFuture<Void>> pendingSaves = new ArrayList<>();
    final List<FriendChange> saved = new ArrayList<>();
    final CompletableFuture<FriendsSnapshot> pendingLoad = new CompletableFuture<>();

    @Override
    public CompletableFuture<FriendsSnapshot> loadAll() {
      return pendingLoad;
    }

    @Override
    public CompletableFuture<Void> save(FriendChange change) {
      var write = new CompletableFuture<Void>();
      pendingSaves.add(write);
      return write.thenRun(() -> saved.add(change));
    }

    @Override
    public CompletableFuture<Void> saveSuggestion(Suggestion tip) {
      return CompletableFuture.completedFuture(null);
    }

    @Override
    public CompletableFuture<Void> saveSettings(UUID player, FriendSettings settings) {
      return CompletableFuture.completedFuture(null);
    }
  }
}
