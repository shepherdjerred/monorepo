package com.shepherdjerred.thestorm.core.counters;

/**
 * Every gameplay total the server keeps for storm-stats. To count something new, add a constant
 * here: the ingest contract takes any key of this shape, so it does not change. A key is stored
 * forever, so never rename or reuse one.
 */
public enum GameCounter {
  /** Launch tower flights that left the pad, by tower. */
  LAUNCH_TOWER_FLIGHTS("launch_tower_flights", 32),
  /** Completed random teleports, by the biome landed in. Vanilla has about 65 biomes. */
  RANDOM_TELEPORTS("random_teleports", 96),
  /** Clicks that open a conversation with a quest giver, by NPC id. Content has under 30 givers. */
  QUEST_GIVER_VISITS("quest_giver_visits", 96),
  /**
   * Stargate arrivals, by {@code from>to} gate keys on public networks and as {@code private} on
   * every other network. A network of n gates has n(n-1) pairs, so 512 holds about every pair of a
   * 23-gate public network; only travelled pairs take a place.
   */
  STARGATE_TRIPS("stargate_trips", 512),
  /** Successful elevator rides and player-used bridges, gates, doors and switches. */
  MECHANIC_USES("mechanic_uses", 16),
  /** Skill abilities that started, by ability id. */
  SKILL_ABILITIES("skill_abilities", 96),
  /** Spell casts that landed a blow on a creature, once per cast, by spell. */
  SPELL_HITS("spell_hits", 192),
  /** Blocks players placed and broke, as {@code placed} and {@code broken}. No block types. */
  BLOCKS("blocks", 4),
  /** Ender Dragons a player started to fight and then beat, as {@code started} and {@code won}. */
  DRAGON_FIGHTS("dragon_fights", 4),
  /** Whole metres players moved themselves, by the way of moving. */
  DISTANCE_METRES("distance_metres", 32),
  /** Creative visits that opened, as {@code entered}. */
  CREATIVE_VISITS("creative_visits", 4);

  private final String key;
  private final int maxSubkeys;

  GameCounter(String key, int maxSubkeys) {
    this.key = key;
    this.maxSubkeys = maxSubkeys;
  }

  /** The stored and exported name. */
  public String key() {
    return key;
  }

  /**
   * How many different subkeys are ever stored. Counts for any further ones are kept under {@link
   * GameCounters#OTHER}.
   */
  public int maxSubkeys() {
    return maxSubkeys;
  }
}
