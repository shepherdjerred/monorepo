package com.shepherdjerred.thestorm.snd.domain.match;

import com.shepherdjerred.thestorm.snd.domain.bomb.Bomb;
import com.shepherdjerred.thestorm.snd.domain.combatant.TeamColor;
import java.util.List;

/** A surviving team must clear armed objectives that can still eliminate it. */
final class Elimination {
  private Elimination() {}

  static boolean threatened(TeamColor team, List<Bomb> bombs) {
    return bombs.stream()
        .filter(Bomb::armed)
        .anyMatch(
            bomb -> bomb.team().filter(owner -> (owner == team) != bomb.isNuke()).isPresent());
  }
}
