package com.shepherdjerred.thestorm.skylands.domain;

import java.util.List;

/**
 * Who may enter Skylands, as the operator sets it.
 *
 * @param open whether the world has launched; then players earn their way in and the list no longer
 *     matters
 * @param players the names admitted before launch, in any letter case
 */
public record SkylandsAccess(boolean open, List<String> players) {

  public SkylandsAccess {
    players = List.copyOf(players);
    if (players.stream().anyMatch(String::isBlank)) {
      throw new IllegalArgumentException("Skylands access lists a blank player name");
    }
  }

  public boolean lists(String player) {
    return players.stream().anyMatch(player::equalsIgnoreCase);
  }
}
