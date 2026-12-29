package com.shepherdjerred.thestorm.towns.domain.town;

import java.util.HashSet;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/** Leadership and invitations belong to towns. A mayor acts for their town. */
public record Nation(UUID id, String name, Leadership leadership, Membership membership) {
  public record Leadership(UUID lead, Optional<UUID> successor) {}

  public record Membership(Set<UUID> towns, Set<UUID> invited) {
    public Membership {
      towns = Set.copyOf(towns);
      invited = Set.copyOf(invited);
    }
  }

  public UUID lead() {
    return leadership.lead();
  }

  public Optional<UUID> successor() {
    return leadership.successor();
  }

  public Set<UUID> towns() {
    return membership.towns();
  }

  public Set<UUID> invited() {
    return membership.invited();
  }

  public Nation {
    var lead = leadership.lead();
    var successor = leadership.successor();
    var towns = membership.towns();
    var invited = membership.invited();
    if (!TownNames.isPublic(name)
        || !towns.contains(lead)
        || !java.util.Collections.disjoint(towns, invited)
        || (successor.isPresent()
            && (lead.equals(successor.orElseThrow())
                || !towns.contains(successor.orElseThrow())))) {
      throw new IllegalArgumentException("Invalid nation " + id);
    }
  }

  public static Nation found(UUID id, String name, UUID town) {
    return new Nation(
        id, name, new Leadership(town, Optional.empty()), new Membership(Set.of(town), Set.of()));
  }

  public Nation invite(UUID town) {
    var next = new HashSet<>(invited());
    next.add(town);
    return new Nation(id, name, leadership, new Membership(towns(), next));
  }

  public Nation join(UUID town) {
    if (!invited().contains(town)) throw new IllegalArgumentException("No invitation");
    var next = new HashSet<>(towns());
    next.add(town);
    return new Nation(id, name, leadership, new Membership(next, withoutInvite(town)));
  }

  public Nation without(UUID town) {
    var next = new HashSet<>(towns());
    next.remove(town);
    return new Nation(
        id,
        name,
        new Leadership(lead(), successor().filter(t -> !t.equals(town))),
        new Membership(next, withoutInvite(town)));
  }

  private Set<UUID> withoutInvite(UUID town) {
    var remaining = new HashSet<>(invited());
    remaining.remove(town);
    return remaining;
  }

  public Nation offerTo(UUID town) {
    return new Nation(id, name, new Leadership(lead(), Optional.of(town)), membership);
  }

  public Nation transfer() {
    return new Nation(
        id, name, new Leadership(successor().orElseThrow(), Optional.empty()), membership);
  }
}
