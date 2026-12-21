package com.shepherdjerred.thestorm.arena.domain.upgrade;

/** Care package tiers aligned with Minecraft progression and Colosseum boss acts. */
public enum CarePackageTier {
  IRON("Iron"),
  DIAMOND("Diamond"),
  NETHERITE("Netherite");

  private final String title;

  CarePackageTier(String title) {
    this.title = title;
  }

  public String title() {
    return title;
  }

  /**
   * Mid-act waves drop Iron; bosses drop Diamond, and major boss acts (30, 50, 70) drop Netherite.
   */
  public static CarePackageTier forWave(int wave, boolean boss) {
    if (!boss) {
      return IRON;
    }
    return wave == 30 || wave == 50 || wave >= 70 ? NETHERITE : DIAMOND;
  }
}
