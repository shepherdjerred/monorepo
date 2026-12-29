package com.shepherdjerred.thestorm.friends.app;

import com.shepherdjerred.thestorm.core.players.AccessSupport;
import com.shepherdjerred.thestorm.core.players.DelegatedCommand;
import com.shepherdjerred.thestorm.core.players.FriendAccess;
import com.shepherdjerred.thestorm.core.players.IgnoreLookup;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.friends.domain.FriendChange;
import com.shepherdjerred.thestorm.friends.domain.FriendProblem;
import com.shepherdjerred.thestorm.friends.domain.FriendRequest;
import com.shepherdjerred.thestorm.friends.domain.FriendRules;
import com.shepherdjerred.thestorm.friends.domain.FriendSettings;
import com.shepherdjerred.thestorm.friends.domain.FriendsConfig;
import com.shepherdjerred.thestorm.friends.domain.FriendsCopy;
import com.shepherdjerred.thestorm.friends.domain.Friendship;
import java.time.Instant;
import java.time.InstantSource;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import java.util.function.Consumer;
import java.util.random.RandomGenerator;

/** Main-thread reviews. Only committed changes reach the access graph or trigger notifications. */
public final class FriendService {
  public enum Action {
    ADD,
    ACCEPT,
    REMOVE
  }

  public record Outcome(FriendChange change, CompletableFuture<Void> saved) {}

  public record Execution(
      InstantSource time,
      Executor mainThread,
      Consumer<Throwable> reloadFailed,
      RandomGenerator random) {}

  public record Dependencies(
      FriendsConfig limits, Execution runtime, FriendAccess access, IgnoreLookup ignores) {}

  public record Review(String code, UUID other, Plan plan, Instant expires) {}

  private final FriendBook book;
  private final FriendsStore store;
  private final Dependencies dependencies;
  private final Map<UUID, Review> reviews = new HashMap<>();
  private final Set<UUID> pending = new HashSet<>();
  private boolean reloading;

  public FriendService(FriendBook book, FriendsStore store, Dependencies dependencies) {
    this.book = book;
    this.store = store;
    this.dependencies = dependencies;
  }

  public FriendBook book() {
    return book;
  }

  /** Support can end a friendship or withdraw an outgoing request, never create consent. */
  public Optional<AccessSupport.Plan> support(
      AccessSupport.Target target, AccessSupport.Intent intent) {
    if (intent.operation() != AccessSupport.Operation.REVOKE || !"pair".equals(target.scope()))
      return Optional.empty();
    var owner = target.owner();
    var other = target.other();
    var before =
        book.areFriends(owner, other)
            ? FriendsCopy.supportFriends()
            : book.requested(owner, other)
                ? FriendsCopy.supportOutgoing()
                : book.requested(other, owner)
                    ? FriendsCopy.supportIncoming()
                    : FriendsCopy.supportNone();
    var result = plan(owner, other, Action.REMOVE);
    if (!(result instanceof Result.Ok<Plan, FriendProblem>(var selected))) {
      return Optional.of(
          AccessSupport.Plan.inspect(
              new AccessSupport.Snapshot(
                  target, target.scope(), new AccessSupport.Change(before, before), before)));
    }
    var revision =
        java.util.List.of(book.friendsSince(owner, other), book.request(owner, other), selected);
    var snapshot =
        new AccessSupport.Snapshot(
            target,
            target.scope(),
            new AccessSupport.Change(before, FriendsCopy.reviewEnds()),
            revision);
    return Optional.of(
        new AccessSupport.Plan(
            snapshot,
            Optional.of(() ->
                commit(owner, other, selected.change())
                    .fold(
                        outcome -> outcome.saved().thenApply(done -> true),
                        error -> CompletableFuture.completedFuture(false))),
            Optional.empty()));
  }

  public FriendsConfig limits() {
    return dependencies.limits();
  }

  public boolean reloading() {
    return reloading;
  }

  public void cancel(UUID actor) {
    reviews.remove(actor);
  }

  public Optional<Review> current(UUID actor, String code) {
    return Optional.ofNullable(reviews.get(actor))
        .filter(review -> review.code().equals(code) && now().isBefore(review.expires()));
  }

  public Result<Review, FriendProblem> review(UUID actor, UUID other, Action action) {
    cancel(actor);
    return plan(actor, other, action)
        .map(plan -> {
          var code = Long.toUnsignedString(dependencies.runtime().random().nextLong(), 36);
          var review = new Review(code, other, plan, now().plusSeconds(120));
          reviews.put(actor, review);
          return review;
        });
  }

  /** Consume before rechecking. Neither stale previews nor failed saves are reusable. */
  public Result<Outcome, FriendProblem> confirm(UUID actor, String code) {
    var review = current(actor, code);
    if (review.isEmpty()) return Result.err(new FriendProblem.Stale());
    cancel(actor);
    var seen = review.orElseThrow();
    return plan(actor, seen.other(), seen.plan().action())
        .flatMap(fresh -> {
          if (seen.plan().change().getClass() != fresh.change().getClass()
              || !seen.plan().impact().equals(fresh.impact())
              || seen.plan().autoTeleport() != fresh.autoTeleport()) {
            return Result.err(new FriendProblem.Stale());
          }
          return commit(actor, seen.other(), fresh.change());
        });
  }

  public record Plan(
      Action action, FriendChange change, FriendAccess.Impact impact, boolean autoTeleport) {}

  private Result<Plan, FriendProblem> plan(UUID actor, UUID other, Action action) {
    if (busy(actor) || busy(other)) return Result.err(new FriendProblem.Busy());
    if (actor.equals(other)) return Result.err(new FriendProblem.Self());
    if (action != Action.REMOVE && ignored(actor, other))
      return Result.err(new FriendProblem.Unavailable());
    var own = dependencies.access().project(actor, other);
    if (own.isEmpty()) return Result.err(new FriendProblem.Busy());
    var impact = own.orElseThrow();
    var auto = book.settings(actor).tpaAuto();
    var consent = impact.fingerprint(auto);
    var rule =
        switch (action) {
          case ADD -> request(actor, other, consent);
          case ACCEPT -> FriendRules.accept(book, terms(), actor, other);
          case REMOVE -> FriendRules.remove(book, actor, other);
        };
    return rule.flatMap(change -> reviewed(change, actor, other, consent))
        .map(change -> new Plan(action, change, impact, auto));
  }

  private Result<FriendChange, FriendProblem> request(UUID actor, UUID other, String consent) {
    // A pre-migration or changed request must be renewed by its original sender.
    if (book.request(actor, other).filter(old -> !old.consent().equals(consent)).isPresent()) {
      return Result.ok(new FriendChange.Requested(new FriendRequest(actor, other, now(), consent)));
    }
    return FriendRules.add(book, terms(), actor, other);
  }

  private Result<FriendChange, FriendProblem> reviewed(
      FriendChange change, UUID actor, UUID other, String consent) {
    if (change instanceof FriendChange.Requested) {
      return Result.ok(new FriendChange.Requested(new FriendRequest(actor, other, now(), consent)));
    }
    if (!(change instanceof FriendChange.Befriended(var friendship))) return Result.ok(change);
    var sender = dependencies.access().project(other, actor);
    if (sender.isEmpty()) return Result.err(new FriendProblem.Busy());
    var theirs = sender.orElseThrow().fingerprint(book.settings(other).tpaAuto());
    if (book.request(other, actor).filter(old -> old.consent().equals(theirs)).isEmpty()) {
      return Result.err(new FriendProblem.SenderReview());
    }
    var pair = friendship.pair();
    var first = actor.equals(pair.low());
    return Result.ok(
        new FriendChange.Befriended(
            new Friendship(pair, now(), first ? consent : theirs, first ? theirs : consent)));
  }

  public Result<Outcome, FriendProblem> deny(UUID actor, UUID sender) {
    if (busy(actor) || busy(sender)) return Result.err(new FriendProblem.Busy());
    return FriendRules.deny(book, actor, sender).flatMap(change -> commit(actor, sender, change));
  }

  public boolean ignored(UUID actor, UUID other) {
    return dependencies.ignores().ignores(actor, other)
        || dependencies.ignores().ignores(other, actor);
  }

  public Result<CompletableFuture<Void>, FriendProblem> notifyOnline(UUID player, boolean on) {
    return settings(player, book.settings(player).withNotifyOnline(on));
  }

  public Result<CompletableFuture<Void>, FriendProblem> tpaAuto(UUID player, boolean on) {
    return settings(player, book.settings(player).withTpaAuto(on));
  }

  public Result<CompletableFuture<Void>, FriendProblem> suggestions(UUID player, boolean on) {
    return settings(player, book.settings(player).withSuggestions(on));
  }

  private boolean busy(UUID player) {
    return DelegatedCommand.active() || reloading || pending.contains(player);
  }

  private Result<Outcome, FriendProblem> commit(UUID actor, UUID other, FriendChange change) {
    var players = Set.of(actor, other);
    reviews
        .entrySet()
        .removeIf(entry ->
            players.contains(entry.getKey()) && players.contains(entry.getValue().other()));
    return Result.ok(
        new Outcome(change, persist(players, store.save(change), () -> book.apply(change))));
  }

  private Result<CompletableFuture<Void>, FriendProblem> settings(
      UUID player, FriendSettings next) {
    if (busy(player)) return Result.err(new FriendProblem.Busy());
    return Result.ok(
        persist(
            Set.of(player),
            store.saveSettings(player, next),
            () -> book.putSettings(player, next)));
  }

  public Result<CompletableFuture<Void>, FriendProblem> remember(Suggestion tip) {
    if (busy(tip.actor()) || busy(tip.other())) return Result.err(new FriendProblem.Busy());
    return Result.ok(
        persist(
            Set.of(tip.actor(), tip.other()), store.saveSuggestion(tip), () -> book.remember(tip)));
  }

  private CompletableFuture<Void> persist(
      Set<UUID> players, CompletableFuture<Void> write, Runnable publish) {
    pending.addAll(players);
    var saved = new CompletableFuture<Void>();
    var _ =
        write.whenCompleteAsync(
            (ok, failure) -> {
              pending.removeAll(players);
              if (failure == null) {
                publish.run();
                saved.complete(null);
              } else {
                reload(saved, failure);
              }
            },
            dependencies.runtime().mainThread());
    return saved;
  }

  private void reload(CompletableFuture<Void> saved, Throwable failure) {
    reloading = true;
    reviews.clear();
    var _ =
        store
            .loadAll()
            .whenCompleteAsync(
                (snapshot, loadFailure) -> {
                  if (loadFailure != null) {
                    dependencies.runtime().reloadFailed().accept(loadFailure);
                  } else {
                    book.reload(snapshot);
                    reloading = false;
                  }
                  saved.completeExceptionally(failure);
                },
                dependencies.runtime().mainThread());
  }

  private FriendRules.Terms terms() {
    return new FriendRules.Terms(dependencies.limits(), now());
  }

  private Instant now() {
    return dependencies.runtime().time().instant();
  }
}
