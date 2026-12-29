package com.shepherdjerred.thestorm.towns.domain.town;

/** A designation stays with its claim when a resident moves out. */
public enum LandZone {
  OPEN,
  RESERVED,
  LOT;

  public boolean acceptsHome(TownCharter charter) {
    return this == LOT || (this == OPEN && !charter.markedLotsOnly());
  }
}
