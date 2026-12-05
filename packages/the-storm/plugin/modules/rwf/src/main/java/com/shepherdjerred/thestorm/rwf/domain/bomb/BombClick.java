package com.shepherdjerred.thestorm.rwf.domain.bomb;

import com.shepherdjerred.thestorm.rwf.domain.combatant.CombatantId;
import com.shepherdjerred.thestorm.rwf.domain.combatant.TeamColor;
import java.time.Instant;
import java.util.Optional;

/**
 * A living combatant right-clicks a bomb while holding a Bomb Fuse.
 *
 * @param clicker who
 * @param team their team
 * @param fuse the bonus on their fuse, if any
 * @param now when
 * @param bonusSeconds extra seconds shaved off the attempt when this combatant joins it
 */
public record BombClick(
    CombatantId clicker, TeamColor team, Optional<FuseBonus> fuse, Instant now, int bonusSeconds) {

  public BombClick {
    if (bonusSeconds < 0) {
      throw new IllegalArgumentException("bonusSeconds must not be negative: " + bonusSeconds);
    }
  }

  /** A click with no extra bonus seconds beyond the fuse itself. */
  public BombClick(CombatantId clicker, TeamColor team, Optional<FuseBonus> fuse, Instant now) {
    this(clicker, team, fuse, now, 0);
  }
}
