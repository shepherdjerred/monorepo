package com.shepherdjerred.thestorm.seasonal.domain;

import java.util.Set;

/**
 * What a community goal or a contest counts. Each variant scores the {@link Signal}s it cares about
 * and ignores the rest.
 */
public sealed interface Metric {

  /** Crops that count as a harvest when broken fully grown. */
  Set<String> CROPS = Set.of("WHEAT", "CARROTS", "POTATOES", "BEETROOTS", "NETHER_WART", "COCOA");

  /** Catches that count as fish; treasure and junk do not. */
  Set<String> FISH = Set.of("COD", "SALMON", "TROPICAL_FISH", "PUFFERFISH");

  /** How much {@code signal} adds (or, for an undone placement, removes). */
  long score(Signal signal);

  /** Materials {@code /seasonal deliver} accepts for this metric; empty for every other kind. */
  default Set<String> deliverable() {
    return Set.of();
  }

  /** Fully grown crops broken. */
  record CropsHarvested() implements Metric {
    @Override
    public long score(Signal signal) {
      return signal instanceof Signal.CropHarvested(var material) && CROPS.contains(material)
          ? 1
          : 0;
    }
  }

  /** Fish reeled in. */
  record FishCaught() implements Metric {
    @Override
    public long score(Signal signal) {
      return signal instanceof Signal.FishCaught(var material, var _) && FISH.contains(material)
          ? 1
          : 0;
    }
  }

  /** Fish reeled in from water cold enough for snow. */
  record IceFishCaught() implements Metric {
    @Override
    public long score(Signal signal) {
      return signal instanceof Signal.FishCaught(var material, var coldWater)
              && coldWater
              && FISH.contains(material)
          ? 1
          : 0;
    }
  }

  /** Blocks of the named materials placed (and kept). */
  record BlocksPlaced(Set<String> materials) implements Metric {
    public BlocksPlaced {
      materials = names(materials);
    }

    @Override
    public long score(Signal signal) {
      return switch (signal) {
        case Signal.BlockPlaced(var material) when materials.contains(material) -> 1;
        case Signal.BlockUnplaced(var material) when materials.contains(material) -> -1;
        default -> 0;
      };
    }
  }

  /** Items of the named materials crafted. */
  record ItemsCrafted(Set<String> materials) implements Metric {
    public ItemsCrafted {
      materials = names(materials);
    }

    @Override
    public long score(Signal signal) {
      return signal instanceof Signal.ItemCrafted(var material, var amount)
              && materials.contains(material)
          ? amount
          : 0;
    }
  }

  /** Mobs of the named entity types killed. */
  record MobsKilled(Set<String> mobs) implements Metric {
    public MobsKilled {
      mobs = names(mobs);
    }

    @Override
    public long score(Signal signal) {
      return signal instanceof Signal.MobKilled(var type) && mobs.contains(type) ? 1 : 0;
    }
  }

  /** Collectibles found in this event's hunts. */
  record HuntFinds() implements Metric {
    @Override
    public long score(Signal signal) {
      return signal instanceof Signal.HuntFound ? 1 : 0;
    }
  }

  /** Completed orders or other named quests. */
  record QuestsCompleted(Set<String> quests) implements Metric {
    public QuestsCompleted {
      quests = Set.copyOf(quests);
      if (quests.isEmpty() || quests.stream().anyMatch(String::isBlank)) {
        throw new IllegalArgumentException("a quest metric needs at least one named quest");
      }
    }

    @Override
    public long score(Signal signal) {
      return signal instanceof Signal.QuestCompleted(var quest) && quests.contains(quest) ? 1 : 0;
    }
  }

  /** Items of the named materials handed in with {@code /seasonal deliver}. */
  record Delivered(Set<String> materials) implements Metric {
    public Delivered {
      materials = names(materials);
    }

    @Override
    public long score(Signal signal) {
      return signal instanceof Signal.Delivered(var material, var amount)
              && materials.contains(material)
          ? amount
          : 0;
    }

    @Override
    public Set<String> deliverable() {
      return materials;
    }
  }

  private static Set<String> names(Set<String> names) {
    if (names.isEmpty()) {
      throw new IllegalArgumentException("a metric must name at least one material or mob");
    }
    names.forEach(Reward::requireMaterial);
    return Set.copyOf(names);
  }
}
