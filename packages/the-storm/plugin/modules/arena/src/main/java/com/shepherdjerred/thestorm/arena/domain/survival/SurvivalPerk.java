package com.shepherdjerred.thestorm.arena.domain.survival;

import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;

/** Rune shrines offer conditional boons rather than permanent stat multipliers. */
public enum SurvivalPerk {
  STONEWARD(
      24, ArenaCopy.survivalPerkStonewardTitle(), ArenaCopy.survivalPerkStonewardDesc(), "RELIC"),
  GALESTRIDE(
      20,
      ArenaCopy.survivalPerkGalestrideTitle(),
      ArenaCopy.survivalPerkGalestrideDesc(),
      "OTHERSIDE"),
  EMBERWEAVE(
      32,
      ArenaCopy.survivalPerkEmberweaveTitle(),
      ArenaCopy.survivalPerkEmberweaveDesc(),
      "PIGSTEP"),
  SOULBOND(
      16,
      ArenaCopy.survivalPerkSoulbondTitle(),
      ArenaCopy.survivalPerkSoulbondDesc(),
      "CREATOR_MUSIC_BOX");
  private final int price;
  private final String title;
  private final String description;
  private final String disc;

  SurvivalPerk(int price, String title, String description, String disc) {
    this.price = price;
    this.title = title;
    this.description = description;
    this.disc = disc;
  }

  public int price() {
    return price;
  }

  public String title() {
    return title;
  }

  public String description() {
    return description;
  }

  public String disc() {
    return disc;
  }
}
