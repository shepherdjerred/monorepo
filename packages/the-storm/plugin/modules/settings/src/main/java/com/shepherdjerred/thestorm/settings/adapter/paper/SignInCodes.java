package com.shepherdjerred.thestorm.settings.adapter.paper;

import com.shepherdjerred.thestorm.settings.adapter.http.AccountWire;
import com.shepherdjerred.thestorm.settings.domain.SettingsCopy;
import java.time.Duration;
import java.time.Instant;
import java.time.InstantSource;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import java.util.function.Function;
import java.util.function.Supplier;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;

/**
 * Asks Storm Account for codes, and has it cancel them all when web settings are switched off. It
 * is used on the main thread, and answers there.
 */
final class SignInCodes {

  /** How long a player waits before asking again. */
  static final Duration PAUSE = Duration.ofSeconds(15);

  record Service(
      Function<String, CompletableFuture<Optional<AccountWire.Code>>> code,
      Supplier<CompletableFuture<Void>> drop) {}

  sealed interface Answer permits Given, Unavailable, Wait {}

  record Given(AccountWire.Code code) implements Answer {}

  record Wait() implements Answer {}

  record Unavailable() implements Answer {}

  private final Map<UUID, Instant> nextAsk = new HashMap<>();
  private final Service service;
  private final InstantSource time;
  private final Executor mainThread;
  private final ComponentLogger logger;

  /** Done once every request sent so far has been answered. */
  private CompletableFuture<Void> asking = CompletableFuture.completedFuture(null);

  private boolean on = true;
  private boolean dropping;
  private boolean dropped;
  private boolean warned;

  SignInCodes(Service service, InstantSource time, Executor mainThread, ComponentLogger logger) {
    this.service = service;
    this.time = time;
    this.mainThread = mainThread;
    this.logger = logger;
  }

  /** What the player reads. What the code does and the warning come before the code. */
  static List<String> lines(String player, String page, AccountWire.Code code) {
    return List.of(SettingsCopy.webCodeWarning(player), SettingsCopy.webCode(page, code.text()));
  }

  CompletableFuture<Answer> ask(UUID player, String link) {
    if (closed()) return CompletableFuture.completedFuture(new Unavailable());
    var now = time.instant();
    nextAsk.values().removeIf(at -> !at.isAfter(now));
    if (nextAsk.containsKey(player)) return CompletableFuture.completedFuture(new Wait());
    nextAsk.put(player, now.plus(PAUSE));
    var asked = service.code().apply(link).handleAsync(this::answer, mainThread);
    asking = CompletableFuture.allOf(asking, asked);
    return asked;
  }

  private Answer answer(Optional<AccountWire.Code> code, Throwable failure) {
    if (failure != null) {
      // Neither the service client nor its failures repeat a link or a code.
      logger.warn("Storm Account did not give a code: {}", failure.getMessage());
      return new Unavailable();
    }
    if (closed()) return new Unavailable();
    return code.<Answer>map(Given::new).orElseGet(Wait::new);
  }

  private boolean closed() {
    return !on || dropping;
  }

  /**
   * Notes whether web settings are on. When they go off this stops asking first, waits for what was
   * already asked, and then cancels every code. Call it often: it tries again after a failure.
   */
  void switched(boolean nowOn) {
    on = nowOn;
    if (on) {
      dropped = false;
      return;
    }
    if (dropped || dropping) return;
    dropping = true;
    var _ =
        asking
            .thenCompose(_ -> service.drop().get())
            .whenCompleteAsync((_, failure) -> finished(failure), mainThread);
  }

  private void finished(Throwable failure) {
    dropping = false;
    dropped = failure == null && !on;
    if (failure != null && !warned)
      logger.warn("Storm Account did not cancel its codes yet: {}", failure.getMessage());
    warned = failure != null;
  }
}
