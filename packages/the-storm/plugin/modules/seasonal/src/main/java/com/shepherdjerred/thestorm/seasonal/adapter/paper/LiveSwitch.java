package com.shepherdjerred.thestorm.seasonal.adapter.paper;

import com.shepherdjerred.thestorm.seasonal.app.SeasonalSwitch;
import java.time.Duration;
import java.time.Instant;
import java.time.InstantSource;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;
import java.util.function.Supplier;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.jspecify.annotations.Nullable;

/**
 * The seasonal kill switch. It starts off, is evaluated when the module enables, and is evaluated
 * again (at most once a minute) when a player joins, so turning the flag off stops events without a
 * restart or a polling timer. A failed evaluation keeps the last answer; without a Flags provider
 * events stay off.
 */
final class LiveSwitch implements SeasonalSwitch {

  static final Duration REFRESH_AFTER = Duration.ofMinutes(1);

  private final @Nullable Supplier<CompletableFuture<Boolean>> evaluate;
  private final InstantSource time;
  private final Executor mainThread;
  private final ComponentLogger logger;
  private final AtomicBoolean live = new AtomicBoolean(false);
  private final List<Consumer<Boolean>> changes = new ArrayList<>();
  private @Nullable Instant evaluatedAt;
  private boolean evaluating;
  private boolean resolved;

  LiveSwitch(
      @Nullable Supplier<CompletableFuture<Boolean>> evaluate,
      InstantSource time,
      Executor mainThread,
      ComponentLogger logger) {
    this.evaluate = evaluate;
    this.time = time;
    this.mainThread = mainThread;
    this.logger = logger;
  }

  @Override
  public boolean live() {
    return live.get();
  }

  boolean resolved() {
    return resolved;
  }

  /** Runs {@code change} on the main thread for the first answer or a later change. */
  void onChange(Consumer<Boolean> change) {
    changes.add(change);
  }

  /** Evaluates the flag unless it was evaluated within the last minute. Main thread. */
  void refresh() {
    var now = time.instant();
    if (evaluate == null
        || evaluating
        || (evaluatedAt != null && now.isBefore(evaluatedAt.plus(REFRESH_AFTER)))) {
      return;
    }
    evaluating = true;
    evaluatedAt = now;
    var _ =
        evaluate
            .get()
            .whenCompleteAsync(
                (enabled, failure) -> {
                  evaluating = false;
                  if (failure != null) {
                    logger.warn(
                        "Seasonal events flag could not be evaluated; keeping {}", live(), failure);
                    return;
                  }
                  set(Boolean.TRUE.equals(enabled));
                },
                mainThread);
  }

  /** Sets the answer directly and notifies listeners when it first resolves or changes. */
  void set(boolean enabled) {
    var changed = live.getAndSet(enabled) != enabled;
    var firstAnswer = !resolved;
    resolved = true;
    if (changed || firstAnswer) {
      logger.info("Seasonal events are now {}", enabled ? "running" : "paused");
      changes.forEach(change -> change.accept(enabled));
    }
  }
}
