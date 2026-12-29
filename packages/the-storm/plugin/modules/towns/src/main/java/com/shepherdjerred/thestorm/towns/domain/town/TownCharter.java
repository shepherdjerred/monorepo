package com.shepherdjerred.thestorm.towns.domain.town;

import java.util.EnumSet;
import java.util.Optional;
import java.util.Set;

/** Presets are shortcuts for these seven independent answers. */
public record TownCharter(Set<Rule> enabled) {
  public enum Rule {
    EXPANSION,
    LOTS,
    OUTSIDERS,
    VISITORS,
    FRIENDS,
    DOORS,
    STORAGE
  }

  public enum Preset {
    STANDARD,
    TOGETHER,
    PLANNED;

    public TownCharter charter() {
      return switch (this) {
        case STANDARD -> DEFAULT;
        case TOGETHER ->
            new TownCharter(
                Set.of(
                    Rule.EXPANSION,
                    Rule.OUTSIDERS,
                    Rule.VISITORS,
                    Rule.FRIENDS,
                    Rule.DOORS,
                    Rule.STORAGE));
        case PLANNED -> new TownCharter(Set.of(Rule.LOTS));
      };
    }
  }

  private static final TownCharter DEFAULT =
      new TownCharter(Set.of(Rule.EXPANSION, Rule.OUTSIDERS, Rule.FRIENDS, Rule.DOORS));

  public TownCharter {
    enabled = Set.copyOf(enabled);
  }

  public Optional<Preset> preset() {
    for (var preset : Preset.values()) {
      if (equals(preset.charter())) return Optional.of(preset);
    }
    return Optional.empty();
  }

  public TownCharter with(Rule rule, boolean on) {
    var updated = EnumSet.noneOf(Rule.class);
    updated.addAll(enabled);
    if (on) updated.add(rule);
    else updated.remove(rule);
    return new TownCharter(updated);
  }

  public boolean membersClaim() {
    return enabled.contains(Rule.EXPANSION);
  }

  public boolean markedLotsOnly() {
    return enabled.contains(Rule.LOTS);
  }

  public boolean outsideHomes() {
    return enabled.contains(Rule.OUTSIDERS);
  }

  public boolean memberGuests() {
    return enabled.contains(Rule.VISITORS);
  }

  public boolean friendGuests() {
    return enabled.contains(Rule.FRIENDS);
  }

  public boolean sharedDoors() {
    return enabled.contains(Rule.DOORS);
  }

  public boolean sharedStorage() {
    return enabled.contains(Rule.STORAGE);
  }
}
