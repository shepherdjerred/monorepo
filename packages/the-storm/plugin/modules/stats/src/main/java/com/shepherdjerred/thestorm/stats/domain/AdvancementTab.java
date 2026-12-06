package com.shepherdjerred.thestorm.stats.domain;

/** Canonical advancement tabs in {@code ingest-v1.json}. */
public enum AdvancementTab {
  A_SURVIVAL("a_survival"),
  B_TRACKS("b_tracks"),
  C_SKILLS("c_skills"),
  D_SPELLS("d_spells"),
  E_ARENA("e_arena"),
  F_SEARCH("f_search"),
  VANILLA("vanilla");

  private final String wire;

  AdvancementTab(String wire) {
    this.wire = wire;
  }

  public String wire() {
    return wire;
  }
}
