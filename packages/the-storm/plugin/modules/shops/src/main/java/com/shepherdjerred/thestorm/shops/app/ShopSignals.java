package com.shepherdjerred.thestorm.shops.app;

import java.util.List;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.function.Consumer;

/** Post-commit notifications that a player's shop progress may have changed. */
public final class ShopSignals {
  private final List<Consumer<UUID>> listeners = new CopyOnWriteArrayList<>();

  public void subscribe(Consumer<UUID> listener) {
    listeners.add(listener);
  }

  public void changed(UUID player) {
    listeners.forEach(listener -> listener.accept(player));
  }
}
