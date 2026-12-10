package com.shepherdjerred.thestorm.creative.domain;

import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.BiPredicate;

/**
 * A membership for build and edit checks in which friends of a plot's owner count as trusted. Only
 * {@link #role} changes: {@link #access} stays the stored roles, so nothing read from here can
 * write a friend into a stored row. A role that is stored always wins, so a denied friend stays
 * denied, and an owner who turned friends off keeps them out. Friendship never grants management:
 * the commands that change roles read stored roles only.
 */
public final class FriendTrust implements PlotMembership {

  private final PlotMembership stored;
  private final BiPredicate<UUID, UUID> friends;

  /**
   * @param stored the membership that holds the real roles
   * @param friends whether the first player and the second are friends
   */
  public FriendTrust(PlotMembership stored, BiPredicate<UUID, UUID> friends) {
    this.stored = stored;
    this.friends = friends;
  }

  @Override
  public Optional<PlotRole> role(PlotId id, UUID actor) {
    return PlotRole.effective(stored.access(id), actor, () -> friendOfOwner(id, actor));
  }

  private boolean friendOfOwner(PlotId id, UUID actor) {
    if (!stored.friendsTrusted(id)) {
      return false;
    }
    var owner = stored.owner(id);
    return owner.isPresent() && friends.test(owner.orElseThrow(), actor);
  }

  @Override
  public Optional<UUID> owner(PlotId id) {
    return stored.owner(id);
  }

  @Override
  public Map<UUID, PlotRole> access(PlotId id) {
    return stored.access(id);
  }

  @Override
  public boolean friendsTrusted(PlotId id) {
    return stored.friendsTrusted(id);
  }

  @Override
  public Set<PlotFlag> flags(PlotId id) {
    return stored.flags(id);
  }

  @Override
  public boolean marked(PlotId id) {
    return stored.marked(id);
  }

  @Override
  public List<PlotId> merged(PlotId id) {
    return stored.merged(id);
  }

  @Override
  public List<List<PlotId>> clusters() {
    return stored.clusters();
  }
}
