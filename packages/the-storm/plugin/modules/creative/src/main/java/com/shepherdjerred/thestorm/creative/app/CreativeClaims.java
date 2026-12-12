package com.shepherdjerred.thestorm.creative.app;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.function.Consumer;

/** Successful player plot claims. */
public final class CreativeClaims {
  private final List<Consumer<UUID>> listeners = new ArrayList<>();

  public void subscribe(Consumer<UUID> listener) {
    listeners.add(listener);
  }

  public void claimed(UUID player) {
    List.copyOf(listeners).forEach(listener -> listener.accept(player));
  }
}
