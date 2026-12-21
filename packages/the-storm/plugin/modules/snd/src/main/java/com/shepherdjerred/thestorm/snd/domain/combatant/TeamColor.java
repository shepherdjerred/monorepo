// Ported from libraryaddict's Red Warfare
// (redwarfare-core/src/me/libraryaddict/core/data/TeamSettings.java);
// see packages/the-storm/NOTICE.
package com.shepherdjerred.thestorm.snd.domain.combatant;

import com.shepherdjerred.thestorm.snd.domain.SndCopy;

/**
 * The teams a map may field. Red Warfare's {@code PLAYER} pseudo-team marks nukes in map data and
 * is not a team; see {@code BombOwner.Nuke}.
 */
public enum TeamColor {
  RED(SndCopy.teamRedDisplay(), SndCopy.teamRedShort()),
  BLUE(SndCopy.teamBlueDisplay(), SndCopy.teamBlueShort()),
  GREEN(SndCopy.teamGreenDisplay(), SndCopy.teamGreenShort()),
  PURPLE(SndCopy.teamPurpleDisplay(), SndCopy.teamPurpleShort()),
  YELLOW(SndCopy.teamYellowDisplay(), SndCopy.teamYellowShort());

  private final String displayName;
  private final String shortName;

  TeamColor(String displayName, String shortName) {
    this.displayName = displayName;
    this.shortName = shortName;
  }

  public String displayName() {
    return displayName;
  }

  public String shortName() {
    return shortName;
  }
}
