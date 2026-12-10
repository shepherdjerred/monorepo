package com.shepherdjerred.thestorm.friends.app;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.friends.domain.FriendChange;
import com.shepherdjerred.thestorm.friends.domain.FriendProblem;
import com.shepherdjerred.thestorm.friends.domain.FriendRules;
import com.shepherdjerred.thestorm.friends.domain.FriendSettings;
import com.shepherdjerred.thestorm.friends.domain.FriendsConfig;
import java.time.InstantSource;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import java.util.function.Consumer;
import java.util.function.Function;

/**
 * Friend requests, answers, removals and settings. A change applies to the {@link FriendBook} at
 * once and is saved behind it. If a save fails, the whole book is reloaded from storage and every
 * change is refused until that finishes. Main thread only.
 */
public final class FriendService {

  /** An accepted change and its save, which completes on the main thread. */
  public record Outcome(FriendChange change, CompletableFuture<Void> saved) {}

  /** Collaborators that are not friend state. */
  public record Dependencies(
      FriendsConfig limits,
      InstantSource time,
      Executor mainThread,
      Consumer<Throwable> reloadFailed) {}

  private final FriendBook book;
  private final FriendsStore store;
  private final Dependencies dependencies;
  private boolean reloading;

  public FriendService(FriendBook book, FriendsStore store, Dependencies dependencies) {
    this.book = book;
    this.store = store;
    this.dependencies = dependencies;
  }

  public FriendBook book() {
    return book;
  }

  public FriendsConfig limits() {
    return dependencies.limits();
  }

  /** {@code actor} asks {@code target}, or accepts the request {@code target} already sent. */
  public Result<Outcome, FriendProblem> add(UUID actor, UUID target) {
    return change(graph -> FriendRules.add(graph, terms(), actor, target));
  }

  public Result<Outcome, FriendProblem> accept(UUID actor, UUID sender) {
    return change(graph -> FriendRules.accept(graph, terms(), actor, sender));
  }

  public Result<Outcome, FriendProblem> deny(UUID actor, UUID sender) {
    return change(graph -> FriendRules.deny(graph, actor, sender));
  }

  /** Ends a friendship, or withdraws the request {@code actor} sent {@code other}. */
  public Result<Outcome, FriendProblem> remove(UUID actor, UUID other) {
    return change(graph -> FriendRules.remove(graph, actor, other));
  }

  /** Turns friends' online and offline notices on or off for {@code player}. */
  public Result<CompletableFuture<Void>, FriendProblem> notifyOnline(UUID player, boolean on) {
    return settings(player, book.settings(player).withNotifyOnline(on));
  }

  /** Turns accepting friends' {@code /tpa} without asking on or off for {@code player}. */
  public Result<CompletableFuture<Void>, FriendProblem> tpaAuto(UUID player, boolean on) {
    return settings(player, book.settings(player).withTpaAuto(on));
  }

  /** True while the book is reloading after a failed save; changes are refused meanwhile. */
  public boolean reloading() {
    return reloading;
  }

  private Result<Outcome, FriendProblem> change(
      Function<FriendBook, Result<FriendChange, FriendProblem>> rule) {
    if (reloading) {
      return Result.err(new FriendProblem.Busy());
    }
    return rule.apply(book)
        .map(change -> {
          book.apply(change);
          return new Outcome(change, persist(store.save(change)));
        });
  }

  private Result<CompletableFuture<Void>, FriendProblem> settings(
      UUID player, FriendSettings next) {
    if (reloading) {
      return Result.err(new FriendProblem.Busy());
    }
    book.putSettings(player, next);
    return Result.ok(persist(store.saveSettings(player, next)));
  }

  private CompletableFuture<Void> persist(CompletableFuture<Void> write) {
    var saved = new CompletableFuture<Void>();
    var _ =
        write.whenCompleteAsync(
            (ok, failure) -> {
              if (failure == null) {
                saved.complete(null);
              } else {
                reload(saved, failure);
              }
            },
            dependencies.mainThread());
    return saved;
  }

  private void reload(CompletableFuture<Void> saved, Throwable failure) {
    reloading = true;
    var _ =
        store
            .loadAll()
            .whenCompleteAsync(
                (snapshot, loadFailure) -> {
                  if (loadFailure != null) {
                    dependencies.reloadFailed().accept(loadFailure);
                  } else {
                    book.reload(snapshot);
                    reloading = false;
                  }
                  saved.completeExceptionally(failure);
                },
                dependencies.mainThread());
  }

  private FriendRules.Terms terms() {
    return new FriendRules.Terms(dependencies.limits(), now());
  }

  private java.time.Instant now() {
    return dependencies.time().instant();
  }
}
