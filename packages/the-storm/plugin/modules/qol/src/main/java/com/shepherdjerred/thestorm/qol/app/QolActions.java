package com.shepherdjerred.thestorm.qol.app;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.function.Consumer;

/** Successful manual player actions. */
public final class QolActions {
  public record Action(UUID player, String kind) {}

  private final List<Consumer<Action>> listeners = new ArrayList<>();

  public void subscribe(Consumer<Action> listener) {
    listeners.add(listener);
  }

  public void emit(UUID player, String kind) {
    listeners.forEach(listener -> listener.accept(new Action(player, kind)));
  }
}
