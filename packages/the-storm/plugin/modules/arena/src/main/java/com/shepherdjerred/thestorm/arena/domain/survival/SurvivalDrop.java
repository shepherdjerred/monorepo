package com.shepherdjerred.thestorm.arena.domain.survival;

import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;

/** Field salvage rewards positioning and existing Minecraft systems without clearing a wave. */
public enum SurvivalDrop {
  WILDGROWTH(
      ArenaCopy.survivalDropWildgrowthTitle(),
      "MOSS_BLOCK",
      ArenaCopy.survivalDropWildgrowthDesc()),
  REDSTONE_SURGE(
      ArenaCopy.survivalDropRedstoneSurgeTitle(),
      "REDSTONE",
      ArenaCopy.survivalDropRedstoneSurgeDesc()),
  RESONANT_SHARD(
      ArenaCopy.survivalDropResonantShardTitle(),
      "AMETHYST_SHARD",
      ArenaCopy.survivalDropResonantShardDesc()),
  COPPER_PULSE(
      ArenaCopy.survivalDropCopperPulseTitle(),
      "COPPER_INGOT",
      ArenaCopy.survivalDropCopperPulseDesc()),
  MASONS_ECHO(
      ArenaCopy.survivalDropMasonsEchoTitle(), "BRICKS", ArenaCopy.survivalDropMasonsEchoDesc());
  private final String title;
  private final String material;
  private final String description;

  SurvivalDrop(String title, String material, String description) {
    this.title = title;
    this.material = material;
    this.description = description;
  }

  public String title() {
    return title;
  }

  public String material() {
    return material;
  }

  public String description() {
    return description;
  }
}
