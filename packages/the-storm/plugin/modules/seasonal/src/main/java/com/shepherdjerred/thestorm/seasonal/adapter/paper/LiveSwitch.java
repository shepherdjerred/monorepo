package com.shepherdjerred.thestorm.seasonal.adapter.paper;

import com.shepherdjerred.thestorm.core.expansion.ManagedGameplay;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalSwitch;
import java.time.Duration;
import java.time.Instant;
import java.time.InstantSource;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;
import java.util.function.Supplier;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.jspecify.annotations.Nullable;

/**
 * An event or presentation switch. It starts off, is evaluated when the module enables, and is
 * evaluated again (at most once a minute) when a player joins, so turning the flag off stops events
 * without a restart or a polling timer. A failed evaluation keeps the last answer; without a Flags
 * provider events stay off.
 */
final class LiveSwitch implements SeasonalSwitch {

  static final Duration REFRESH_AFTER = Duration.ofMinutes(1);

  private static final UUID SYSTEM_ACTOR = new UUID(0L, 0L);

  record Sources(InstantSource time, Executor mainThread, ComponentLogger logger) {}

  private final String subject;
  private final @Nullable Supplier<CompletableFuture<Boolean>> evaluate;
  private final Sources sources;
  private final AtomicBoolean live = new AtomicBoolean(false);
  private final List<Consumer<Boolean>> changes = new ArrayList<>();
  private @Nullable Instant evaluatedAt;
  private boolean evaluating;
  private boolean resolved;

  LiveSwitch(
      String subject, @Nullable Supplier<CompletableFuture<Boolean>> evaluate, Sources sources) {
    this.subject = subject;
    this.evaluate = evaluate;
    this.sources = sources;
  }

  static LiveSwitch managed(ModuleContext context, String key, String subject) {
    var evaluate = evaluation(context, key);
    if (evaluate == null) {
      context.logger().info("{} are paused: no flags evaluation configuration", subject);
    }
    return new LiveSwitch(
        subject,
        evaluate,
        new Sources(context.time(), context.scheduler().mainThread(), context.logger()));
  }

  private static @Nullable Supplier<CompletableFuture<Boolean>> evaluation(
      ModuleContext context, String key) {
    var gameplay = context.services().find(ManagedGameplay.class);
    if (gameplay.isEmpty()) return null;
    var managed = gameplay.orElseThrow();
    return () ->
        managed.enabledOrDefault(
            key,
            SYSTEM_ACTOR,
            true,
            failure ->
                context.logger().warn("Flag provider unavailable for {}; using default true", key));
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
    var now = sources.time().instant();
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
                    sources
                        .logger()
                        .warn(
                            "{} flag could not be evaluated; keeping {}", subject, live(), failure);
                    return;
                  }
                  set(Boolean.TRUE.equals(enabled));
                },
                sources.mainThread());
  }

  /** Sets the answer directly and notifies listeners when it first resolves or changes. */
  void set(boolean enabled) {
    var changed = live.getAndSet(enabled) != enabled;
    var firstAnswer = !resolved;
    resolved = true;
    if (changed || firstAnswer) {
      sources.logger().info("{} are now {}", subject, enabled ? "running" : "paused");
      changes.forEach(change -> change.accept(enabled));
    }
  }
}
