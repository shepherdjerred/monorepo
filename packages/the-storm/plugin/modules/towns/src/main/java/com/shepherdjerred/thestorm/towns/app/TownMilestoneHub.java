package com.shepherdjerred.thestorm.towns.app;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.function.Consumer;

/** Delivers {@link TownMilestones} to subscribers. Main thread only. */
public final class TownMilestoneHub implements TownMilestones {

  private final List<Consumer<Milestone>> listeners = new ArrayList<>();

  private final TownsState state;

  TownMilestoneHub(TownsState state) {
    this.state = state;
  }

  /** A saved join of a town. Camps, leaving, and kicks are not joins. */
  public void memberJoined(String town, UUID player) {
    var joined = state.named(town);
    if (joined.isEmpty() || joined.get().isCamp()) {
      return;
    }
    publish(new TownMilestones.Milestone.Joined(town, player));
  }

  public void invitationAccepted(UUID inviter) {
    publish(new TownMilestones.Milestone.InvitationAccepted(inviter));
  }

  public void memberInvited(String town, UUID player) {
    publish(new TownMilestones.Milestone.Invited(town, player));
  }

  @Override
  public Subscription subscribe(Consumer<Milestone> listener) {
    listeners.add(listener);
    return () -> listeners.remove(listener);
  }

  void publish(Milestone milestone) {
    List.copyOf(listeners).forEach(listener -> listener.accept(milestone));
  }
}
