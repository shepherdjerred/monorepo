package com.shepherdjerred.thestorm.settings.app;

import com.shepherdjerred.thestorm.core.players.AccessSupport.Area;
import com.shepherdjerred.thestorm.core.players.AccessSupport.Operation;
import com.shepherdjerred.thestorm.core.players.AccessSupport.Plan;
import com.shepherdjerred.thestorm.core.players.AccessSupport.Snapshot;
import java.time.Instant;
import java.time.InstantSource;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import java.util.function.Predicate;
import java.util.function.Supplier;
import java.util.random.RandomGenerator;

/**
 * A review is single-use. Persist the intent before changing gameplay and the outcome afterwards.
 */
public final class AccessDesk {

  public enum Outcome {
    PENDING,
    STALE,
    FAILED,
    SAVED
  }

  public record Request(UUID actor, String ownerName, String reason, Operation operation) {
    public Request {
      if (reason.isBlank()
          || reason.length() > 160
          || reason.chars().anyMatch(Character::isISOControl)) {
        throw new IllegalArgumentException("Invalid reason");
      }
    }
  }

  public record Receipt(UUID id, Request request, Snapshot snapshot, Instant when) {}

  public record Approval(UUID actor, String reason, Operation operation, Instant when) {}

  public record Grant(UUID other, String place, String before, String after) {}

  public record History(UUID id, Approval approval, Grant grant, Outcome outcome) {}

  public interface Journal {
    CompletableFuture<Void> start(Receipt receipt);

    CompletableFuture<Void> finish(Receipt receipt, Outcome result);

    CompletableFuture<List<History>> history(UUID owner, Area area);
  }

  public record Ticket(Receipt receipt, Supplier<Optional<Plan>> refresh, Instant deadline) {}

  private record Undo(
      Receipt original, Snapshot restored, Supplier<Optional<Plan>> refresh, Instant deadline) {}

  private final Map<UUID, Ticket> reviews = new HashMap<>();
  private final Map<UUID, Undo> undos = new HashMap<>();
  private final InstantSource clock;
  private final RandomGenerator random;
  private final Executor main;
  private final Journal journal;

  public AccessDesk(InstantSource clock, RandomGenerator random, Executor main, Journal journal) {
    this.clock = clock;
    this.random = random;
    this.main = main;
    this.journal = journal;
  }

  public Optional<Receipt> preview(Request request, Supplier<Optional<Plan>> lookup) {
    prune();
    reviews.remove(request.actor());
    var selected = lookup.get().filter(plan -> plan.apply().isPresent());
    if (selected.isEmpty()) return Optional.empty();
    var receipt =
        new Receipt(
            new UUID(random.nextLong(), random.nextLong()),
            request,
            selected.orElseThrow().snapshot(),
            clock.instant());
    reviews.put(request.actor(), new Ticket(receipt, lookup, clock.instant().plusSeconds(120)));
    return Optional.of(receipt);
  }

  public Optional<Receipt> undo(UUID actor, UUID id, String reason, Predicate<Area> allowed) {
    prune();
    var saved = undos.get(id);
    if (saved == null
        || !actor.equals(saved.original().request().actor())
        || !allowed.test(saved.restored().target().area())) return Optional.empty();
    var request =
        new Request(actor, saved.original().request().ownerName(), reason, Operation.UNDO);
    return preview(
        request,
        () ->
            saved
                .refresh()
                .get()
                .filter(plan -> undos.containsKey(id) && plan.snapshot().equals(saved.restored())));
  }

  private void prune() {
    var now = clock.instant();
    reviews.values().removeIf(ticket -> !now.isBefore(ticket.deadline()));
    undos.values().removeIf(item -> !now.isBefore(item.deadline()));
  }

  public void cancel(UUID actor, UUID id) {
    reviews.computeIfPresent(
        actor, (key, ticket) -> ticket.receipt().id().equals(id) ? null : ticket);
  }

  public CompletableFuture<Outcome> confirm(UUID actor, UUID id, Predicate<Receipt> authorized) {
    prune();
    var ticket = reviews.get(actor);
    if (ticket == null || !id.equals(ticket.receipt().id()))
      return CompletableFuture.completedFuture(Outcome.STALE);
    reviews.remove(actor);
    var receipt = ticket.receipt();
    if (!authorized.test(receipt)) return CompletableFuture.completedFuture(Outcome.STALE);
    return journal
        .start(receipt)
        .thenComposeAsync(ignored -> apply(ticket, authorized), main)
        .thenComposeAsync(
            result -> journal.finish(receipt, result).thenApply(done -> result), main);
  }

  private CompletableFuture<Outcome> apply(Ticket ticket, Predicate<Receipt> authorized) {
    prune();
    var receipt = ticket.receipt();
    if (!clock.instant().isBefore(ticket.deadline()) || !authorized.test(receipt)) {
      return CompletableFuture.completedFuture(Outcome.STALE);
    }
    var refreshed =
        ticket
            .refresh()
            .get()
            .filter(plan -> plan.snapshot().equals(receipt.snapshot()))
            .filter(plan -> plan.apply().isPresent());
    if (refreshed.isEmpty()) return CompletableFuture.completedFuture(Outcome.STALE);
    var plan = refreshed.orElseThrow();
    return plan.apply()
        .orElseThrow()
        .get()
        .thenApplyAsync(
            saved -> {
              if (!saved) return Outcome.FAILED;
              undos
                  .values()
                  .removeIf(entry -> entry.restored().target().equals(receipt.snapshot().target()));
              plan.inverse()
                  .ifPresent(inverse ->
                      inverse
                          .get()
                          .ifPresent(after ->
                              undos.put(
                                  receipt.id(),
                                  new Undo(
                                      receipt,
                                      after.snapshot(),
                                      inverse,
                                      clock.instant().plusSeconds(600)))));
              return Outcome.SAVED;
            },
            main);
  }
}
