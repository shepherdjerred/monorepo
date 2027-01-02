package com.shepherdjerred.thestorm.skyplay.domain.fishing;

import java.time.Duration;
import java.util.List;

/**
 * Fishing in the void.
 *
 * @param depth how many blocks below the angler's feet a hook comes to rest
 * @param bite when something bites
 * @param luck how much each level of Luck of the Sea adds to the weight of treasure, as a part of
 *     its own weight
 * @param catches everything the void holds
 */
public record FishingConfig(int depth, Bite bite, double luck, List<Catch> catches) {

  /** The server takes a hook back once it is this far from its angler. */
  private static final int ROD_REACH = 32;

  public FishingConfig {
    catches = List.copyOf(catches);
    require(depth >= 1 && depth < ROD_REACH, "a hook rests 1 to 31 blocks down");
    require(luck >= 0 && luck <= 5, "luck must be 0 to 5");
    require(!catches.isEmpty(), "the void holds nothing");
    require(
        catches.stream().map(Catch::item).distinct().count() == catches.size(),
        "a catch is listed twice");
  }

  /**
   * When something bites, and for how long.
   *
   * @param least the shortest wait
   * @param most the longest wait, without Lure
   * @param perLure how much each level of Lure takes off the longest wait
   * @param held how long a bite lasts before it gets away
   */
  public record Bite(Duration least, Duration most, Duration perLure, Duration held) {
    public Bite {
      require(least.isPositive() && most.compareTo(least) >= 0, "bite waits are out of order");
      require(!perLure.isNegative() && held.isPositive(), "a bite must last");
    }
  }

  /**
   * One thing to catch.
   *
   * @param item a {@link SkyFish}, a Skylands material, {@code STORM_SHARD} or {@code SPELL_SCROLL}
   *     in capitals, or a vanilla item such as {@code minecraft:name_tag}
   * @param weight how often it comes up against the others
   * @param most the most that comes up at once; the least is one
   * @param treasure whether Luck of the Sea makes it likelier
   */
  public record Catch(String item, int weight, int most, boolean treasure) {
    public Catch {
      require(!item.isBlank() && weight >= 1, "a catch needs an item and a weight");
      require(most >= 1 && most <= 16, "1 to 16 of an item come up at once");
    }
  }

  private static void require(boolean holds, String message) {
    if (!holds) {
      throw new IllegalArgumentException(message);
    }
  }
}
