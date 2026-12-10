// Ported from libraryaddict's Red Warfare
// (redwarfare-arcade/src/me/libraryaddict/arcade/game/searchanddestroy/SearchAndDestroy.java,
// getCreditsWin/Lose/Kill,
// redwarfare-arcade/src/me/libraryaddict/arcade/game/Game.java, deathAfk, and
// redwarfare-arcade/src/me/libraryaddict/arcade/managers/WinManager.java); see
// packages/the-storm/NOTICE.
package com.shepherdjerred.thestorm.rwf.domain.reward;

import java.time.Duration;
import java.util.Objects;

/**
 * What a match pays in Red Warfare credits. A player earns {@code win} or {@code lose}, plus {@code
 * kill} for each kill up to {@code killCap} credits in all, and that total is scaled by how many of
 * the combatants were human: a match with no humans but you pays {@code botFloor} of it, a full
 * human match pays in full. Anyone AFK for the whole match earns nothing and loses {@code
 * afkPenalty} instead, never scaled.
 *
 * @param win credits for being on the winning team
 * @param lose credits for anyone else, including everyone after a draw
 * @param kill credits for each kill credited to the player
 * @param killCap the most kill credits one match pays one player
 * @param afkPenalty credits taken from a player AFK for the whole match, instead of any pay
 * @param botFloor the share of the total paid when no other combatant is human, 0 to 1
 * @param minMatchLength matches shorter than this pay, and charge, nobody
 */
public record Payout(
    int win,
    int lose,
    int kill,
    int killCap,
    int afkPenalty,
    double botFloor,
    Duration minMatchLength) {

  /**
   * Red Warfare's own rates: 3 for a win, 1 for a loss, nothing per kill and 2 taken from anyone
   * AFK. The scaling by human share, and its quarter floor, are this port's.
   */
  public static final Payout RED_WARFARE = new Payout(3, 1, 0, 0, 2, 0.25, Duration.ofMinutes(1));

  public Payout {
    Objects.requireNonNull(minMatchLength, "minMatchLength");
    if (win < 0 || lose < 0 || kill < 0 || killCap < 0 || afkPenalty < 0) {
      throw new IllegalArgumentException("credit rates must not be negative");
    }
    if (!(botFloor >= 0 && botFloor <= 1)) {
      throw new IllegalArgumentException("botFloor must be 0-1: " + botFloor);
    }
    if (minMatchLength.isNegative()) {
      throw new IllegalArgumentException("minMatchLength must not be negative");
    }
  }

  /**
   * What one eligible, non-AFK player earns: {@code round((base + kill credits) × (botFloor + (1 -
   * botFloor) × humanShare))}, where the kill credits are {@code kill × kills} capped at {@code
   * killCap}.
   *
   * @param won whether they were on the winning team
   * @param kills the kills credited to them this match
   * @param humanShare the fraction of combatants who were human, 0 to 1
   */
  public long earned(boolean won, int kills, double humanShare) {
    if (kills < 0) {
      throw new IllegalArgumentException("kills must not be negative: " + kills);
    }
    var killCredits = Math.min((long) kill * kills, killCap);
    return scale((won ? win : lose) + killCredits, humanShare);
  }

  /**
   * {@code round(total × (botFloor + (1 - botFloor) × humanShare))}.
   *
   * @param total the unscaled credits
   * @param humanShare the fraction of combatants who were human, 0 to 1
   */
  public long scale(long total, double humanShare) {
    if (total < 0) {
      throw new IllegalArgumentException("total must not be negative: " + total);
    }
    if (!(humanShare >= 0 && humanShare <= 1)) {
      throw new IllegalArgumentException("humanShare must be 0-1: " + humanShare);
    }
    return Math.round(total * (botFloor + (1 - botFloor) * humanShare));
  }

  /** The human fraction of a roster. */
  public static double humanShare(int humans, int combatants) {
    if (combatants <= 0 || humans < 0 || humans > combatants) {
      throw new IllegalArgumentException("need 0 <= humans <= combatants, combatants > 0");
    }
    return humans / (double) combatants;
  }
}
