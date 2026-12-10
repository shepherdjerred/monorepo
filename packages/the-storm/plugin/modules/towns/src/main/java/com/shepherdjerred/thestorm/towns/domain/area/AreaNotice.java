package com.shepherdjerred.thestorm.towns.domain.area;

/**
 * What to tell a player who crossed from one area into another.
 *
 * @param line one line for chat or the action bar, such as {@code Leaving Spawn · Wilderness}
 * @param title the large title: the name of the area the player is now in
 * @param subtitle the smaller line beneath it
 */
public record AreaNotice(String line, String title, String subtitle) {

  public AreaNotice {
    if (line.isBlank() || title.isBlank() || subtitle.isBlank()) {
      throw new IllegalArgumentException("an area notice needs a line, title and subtitle");
    }
  }
}
