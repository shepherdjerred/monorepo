package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.app.ArenaRun;
import com.shepherdjerred.thestorm.arena.app.RunTally;
import com.shepherdjerred.thestorm.arena.app.store.CrystalRewardStore.Payment;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.Consumer;
import java.util.function.Supplier;
import org.jspecify.annotations.Nullable;

/**
 * Keeps one arena's {@link RunTally} and reports it when the run finishes. Every step is guarded: a
 * counting mistake is logged and never stops the arena. Main thread only.
 */
final class RunCounter {

  private final PaperContext context;
  private final ArenaRunHub runs;
  private final ArenaRun.Arena arena;
  private final List<RunTally> settling = new ArrayList<>();
  private @Nullable RunTally current;

  RunCounter(PaperContext context, ArenaRunHub runs, ArenaRun.Arena arena) {
    this.context = context;
    this.runs = runs;
    this.arena = arena;
  }

  /** The fighters went in for the run {@code id}. */
  void start(UUID id, Supplier<List<RunTally.Entrant>> entrants) {
    context.guarded(
        "starting an arena run's tally",
        () -> current = new RunTally(id, arena, context.time().instant(), entrants.get()));
  }

  /** Adds something to the current run; does nothing before the fighters go in. */
  void count(Consumer<RunTally> update) {
    var tally = current;
    if (tally != null) {
      context.guarded("counting an arena run", () -> update.accept(tally));
    }
  }

  /** Whether {@code player} is dead in the current run. */
  boolean dead(UUID player) {
    return current != null && current.dead(player);
  }

  /** Counts {@code payout} in the current run once it is known, even if the run is over by then. */
  void payout(UUID player, boolean daily, CompletableFuture<Optional<Payment>> payout) {
    var tally = current;
    if (tally == null) {
      return;
    }
    tally.payoutStarted();
    // The caller logs a failed payout; here it only means nothing was paid.
    var _ =
        payout.whenCompleteAsync(
            (payment, failure) ->
                context.guarded(
                    "counting an arena payout",
                    () -> {
                      var crystals =
                          failure == null ? payment.map(Payment::crystals).orElse(0L) : 0L;
                      tally.payoutSettled(player, crystals, daily);
                      report(tally);
                    }),
            context.mainThread());
  }

  /** The run finished: reports it now, or as soon as its last payout is known. */
  void finish(ArenaRun.Ending ending) {
    var tally = current;
    current = null;
    if (tally != null) {
      context.guarded(
          "finishing an arena run's tally",
          () -> {
            tally.end(context.time().instant(), ending);
            settling.add(tally);
            report(tally);
          });
    }
  }

  /** The run was stopped rather than finished: nothing is reported. */
  void discard() {
    current = null;
  }

  /** Leaves {@code player} out of every run not yet reported: their account was reset. */
  void forget(UUID player) {
    if (current != null) {
      current.forget(player);
    }
    settling.forEach(tally -> tally.forget(player));
  }

  private void report(RunTally tally) {
    if (tally.settled()) {
      settling.remove(tally);
      tally.run().ifPresent(runs::publish);
    }
  }
}
