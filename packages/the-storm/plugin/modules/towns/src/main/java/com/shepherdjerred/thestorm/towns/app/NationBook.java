package com.shepherdjerred.thestorm.towns.app;

import com.shepherdjerred.thestorm.towns.domain.town.LandEdit;
import com.shepherdjerred.thestorm.towns.domain.town.Nation;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/** Reads use only committed membership. Pending invitations never grant access. */
public final class NationBook {
  private final Map<UUID, Nation> nations = new HashMap<>();
  private final Map<UUID, UUID> membership = new HashMap<>();
  private volatile Map<UUID, Set<UUID>> audiences = Map.of();

  /** Safe for Chat's async recipients check. Never reads the mutable town index. */
  public Optional<Set<UUID>> audience(UUID player) {
    return Optional.ofNullable(audiences.get(player));
  }

  void refresh(TownsState state) {
    var result = new HashMap<UUID, Set<UUID>>();
    for (var nation : nations.values()) {
      var players = new HashSet<UUID>();
      for (var town : nation.towns())
        players.addAll(state.town(town).orElseThrow().members().keySet());
      var group = Set.copyOf(players);
      for (var player : group) result.put(player, group);
    }
    audiences = Map.copyOf(result);
  }

  void load(List<Nation> stored) {
    nations.clear();
    membership.clear();
    stored.forEach(this::add);
  }

  private void add(Nation nation) {
    nations.put(nation.id(), nation);
    for (var town : nation.towns()) {
      if (membership.putIfAbsent(town, nation.id()) != null)
        throw new IllegalStateException("Town in two nations: " + town);
    }
  }

  public Optional<Nation> of(UUID town) {
    return Optional.ofNullable(nations.get(membership.get(town)));
  }

  public boolean together(UUID a, UUID b) {
    var nation = membership.get(a);
    return nation != null && nation.equals(membership.get(b));
  }

  public Optional<Nation> named(String name) {
    return nations.values().stream().filter(n -> n.name().equalsIgnoreCase(name)).findFirst();
  }

  public List<Nation> invitations(UUID town) {
    return nations.values().stream().filter(n -> n.invited().contains(town)).toList();
  }

  void forget(UUID town) {
    invitations(town).forEach(n -> nations.put(n.id(), n.without(town)));
  }

  void apply(LandEdit.Diplomacy edit) {
    edit.before()
        .ifPresent(before -> {
          nations.remove(before.id());
          before.towns().forEach(membership::remove);
        });
    edit.after().ifPresent(this::add);
    if (edit.action() == LandEdit.Action.JOIN || edit.action() == LandEdit.Action.CREATE)
      forget(edit.town());
  }
}
