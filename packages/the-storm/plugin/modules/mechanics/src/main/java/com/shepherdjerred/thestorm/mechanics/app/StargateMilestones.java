package com.shepherdjerred.thestorm.mechanics.app;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.function.Consumer;

/** Successfully created gates and completed trips. */
public final class StargateMilestones {
  private final List<Consumer<UUID>> created = new ArrayList<>();
  private final List<Consumer<UUID>> travelled = new ArrayList<>();

  public void onCreated(Consumer<UUID> listener) {
    created.add(listener);
  }

  public void onTravelled(Consumer<UUID> listener) {
    travelled.add(listener);
  }

  public void created(UUID player) {
    List.copyOf(created).forEach(listener -> listener.accept(player));
  }

  public void travelled(UUID player) {
    List.copyOf(travelled).forEach(listener -> listener.accept(player));
  }
}
