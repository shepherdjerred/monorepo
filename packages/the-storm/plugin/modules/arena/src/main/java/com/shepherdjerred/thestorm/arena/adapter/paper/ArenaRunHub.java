package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.app.ArenaEvents.Subscription;
import com.shepherdjerred.thestorm.arena.app.ArenaRun;
import com.shepherdjerred.thestorm.arena.app.ArenaRuns;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Consumer;

/** Delivers finished runs to subscribers; a failing listener never reaches the arena. */
final class ArenaRunHub implements ArenaRuns {

  private final PaperContext context;
  private final List<Consumer<ArenaRun>> listeners = new ArrayList<>();

  ArenaRunHub(PaperContext context) {
    this.context = context;
  }

  @Override
  public Subscription subscribe(Consumer<ArenaRun> listener) {
    listeners.add(listener);
    return () -> listeners.remove(listener);
  }

  void publish(ArenaRun run) {
    for (var listener : List.copyOf(listeners)) {
      context.guarded("reporting an arena run", () -> listener.accept(run));
    }
  }
}
