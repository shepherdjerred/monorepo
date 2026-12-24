package com.shepherdjerred.thestorm.settings.adapter.http;

import com.shepherdjerred.thestorm.core.metrics.DependencyHealth;
import java.io.IOException;
import java.time.Duration;
import java.time.Instant;
import java.time.InstantSource;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutionException;
import java.util.function.Function;
import java.util.function.Supplier;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;

/** Applies independently eligible changes in account order on one cancellable worker. */
public final class AccountPoller {

  private static final Duration IDLE_DELAY = Duration.ofSeconds(3);
  private static final Duration RETRY_DELAY = Duration.ofSeconds(20);

  public record Callbacks(
      Supplier<CompletableFuture<Boolean>> enabled,
      Function<AccountWire.Change, CompletableFuture<Optional<AccountWire.Ack>>> apply,
      InstantSource time,
      ComponentLogger logger) {}

  private record Retry(UUID player, Instant at) {}

  private final Map<UUID, Retry> delays = new ConcurrentHashMap<>();
  private final Map<UUID, AccountWire.Ack> awaitingAck = new HashMap<>();
  private final AccountHttp http;
  private final Callbacks callbacks;
  private final DependencyHealth health;
  private final Thread worker;

  public AccountPoller(AccountHttp http, Callbacks callbacks, DependencyHealth health) {
    this.http = http;
    this.callbacks = callbacks;
    this.health = health;
    this.worker = Thread.ofVirtual().name("storm-account-poll").start(this::run);
  }

  public void joined(UUID player) {
    delays.entrySet().removeIf(entry -> entry.getValue().player().equals(player));
  }

  public void stop() {
    worker.interrupt();
  }

  private void run() {
    Optional<UUID> after = Optional.empty();
    while (!Thread.currentThread().isInterrupted()) {
      try {
        after = poll(after);
      } catch (InterruptedException interrupted) {
        Thread.currentThread().interrupt();
      } catch (IOException | ExecutionException | RuntimeException failure) {
        health.failed("changes made on the website wait", failure);
        after = Optional.empty();
        if (!pauseOnFailure()) return;
      }
    }
  }

  private Optional<UUID> poll(Optional<UUID> after)
      throws InterruptedException, IOException, ExecutionException {
    if (!callbacks.enabled().get().get()) {
      Thread.sleep(IDLE_DELAY);
      return Optional.empty();
    }
    var page = http.poll(after);
    health.succeeded();
    if (!page.isEmpty() && callbacks.enabled().get().get()) process(page);
    var next = nextPage(page);
    if (next.isEmpty() && (after.isPresent() || !page.isEmpty())) Thread.sleep(IDLE_DELAY);
    return next;
  }

  private static Optional<UUID> nextPage(List<AccountWire.Change> page) {
    return page.size() == AccountWire.PAGE_SIZE
        ? Optional.of(page.getLast().id())
        : Optional.empty();
  }

  private boolean pauseOnFailure() {
    try {
      Thread.sleep(IDLE_DELAY);
      return true;
    } catch (InterruptedException interrupted) {
      Thread.currentThread().interrupt();
      return false;
    }
  }

  private void process(List<AccountWire.Change> page) throws InterruptedException {
    var now = callbacks.time().instant();
    delays.entrySet().removeIf(entry -> !now.isBefore(entry.getValue().at()));
    for (var change : page) {
      if (delays.containsKey(change.id())) continue;
      try {
        if (!applyOrRetry(change)) defer(change);
      } catch (IOException | ExecutionException | RuntimeException failure) {
        defer(change);
        callbacks
            .logger()
            .warn(
                "Storm Account change could not complete yet ({})",
                failure.getClass().getSimpleName());
      }
    }
  }

  private boolean applyOrRetry(AccountWire.Change change)
      throws InterruptedException, ExecutionException, IOException {
    var ack = awaitingAck.get(change.id());
    if (ack == null) {
      var result = callbacks.apply().apply(change).get();
      if (result.isEmpty()) return false;
      ack = result.orElseThrow();
      awaitingAck.put(change.id(), ack);
    }
    http.acknowledge(change.id(), ack);
    awaitingAck.remove(change.id());
    return true;
  }

  private void defer(AccountWire.Change change) {
    delays.put(
        change.id(), new Retry(change.player(), callbacks.time().instant().plus(RETRY_DELAY)));
  }
}
