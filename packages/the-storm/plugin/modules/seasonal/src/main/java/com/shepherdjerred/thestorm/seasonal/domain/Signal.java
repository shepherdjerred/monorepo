package com.shepherdjerred.thestorm.seasonal.domain;

/**
 * One gameplay happening the Paper adapter reports, named by vanilla material or entity type. A
 * {@link Metric} decides how much it is worth.
 */
public sealed interface Signal {

  /** A fully grown crop broken by a player. */
  record CropHarvested(String material) implements Signal {}

  /** A fishing rod reeled in an item, possibly from water where precipitation is snow. */
  record FishCaught(String material, boolean coldWater) implements Signal {}

  /** A block placed by a player. */
  record BlockPlaced(String material) implements Signal {}

  /** A block this player placed earlier in this session was broken again. */
  record BlockUnplaced(String material) implements Signal {}

  /** Items taken from a crafting result. */
  record ItemCrafted(String material, int amount) implements Signal {}

  /** A non-player mob killed by a player. */
  record MobKilled(String entityType) implements Signal {}

  /** A new collectible found in one of this event's hunts. */
  record HuntFound() implements Signal {}

  /** A named quest completion saved by the quest module. */
  record QuestCompleted(String quest) implements Signal {}

  /** Items handed in with {@code /seasonal deliver}. */
  record Delivered(String material, int amount) implements Signal {}
}
