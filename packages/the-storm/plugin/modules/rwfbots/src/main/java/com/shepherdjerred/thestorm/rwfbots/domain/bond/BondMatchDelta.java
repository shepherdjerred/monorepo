package com.shepherdjerred.thestorm.rwfbots.domain.bond;

import java.util.List;
import java.util.UUID;

/**
 * Immutable summary of what one {@code (playerUuid, personalityId)} pair did during a single match.
 *
 * @param playerUuid the human player
 * @param personalityId the bot personality
 * @param sameTeam whether the player and bot played on the same team
 * @param wonMatch whether the human player's team won the match
 * @param sharedKills enemies defeated while fighting side by side or via assist
 * @param bestStandKills highest enemy kill count reached in a single sustained stand this match
 * @param clutchSaves rescues of a low-health partner from an attacker
 * @param coObjectives bomb plants or defuses completed together
 * @param clutchWin whether the pair won while both alive after fighting back outnumbered
 * @param rivalKills kills exchanged between the player and bot on opposite teams
 * @param memories episodic memory candidates formed during the match
 */
public record BondMatchDelta(
    UUID playerUuid,
    String personalityId,
    boolean sameTeam,
    boolean wonMatch,
    int sharedKills,
    int bestStandKills,
    int clutchSaves,
    int coObjectives,
    boolean clutchWin,
    int rivalKills,
    List<BondMemory> memories) {

  private static final int BASE_ALLIED_POINTS = 10;
  private static final int WIN_BONUS_POINTS = 6;
  private static final int SHARED_KILL_POINTS = 3;
  private static final int STAND_KILL_BONUS = 2;
  private static final int CLUTCH_SAVE_POINTS = 12;
  private static final int CO_OBJECTIVE_POINTS = 10;
  private static final int CLUTCH_WIN_POINTS = 20;
  private static final int RIVAL_DUEL_BASE_POINTS = 4;
  private static final int RIVAL_KILL_POINTS = 4;

  public BondMatchDelta {
    if (personalityId.isBlank()) {
      throw new IllegalArgumentException("personality id must not be blank");
    }
    requireNonNegative("sharedKills", sharedKills);
    requireNonNegative("bestStandKills", bestStandKills);
    requireNonNegative("clutchSaves", clutchSaves);
    requireNonNegative("coObjectives", coObjectives);
    requireNonNegative("rivalKills", rivalKills);
    memories = List.copyOf(memories);
  }

  /** Bond points earned by this match's contribution. */
  public int earnedPoints() {
    if (!sameTeam) {
      return rivalKills > 0 ? RIVAL_DUEL_BASE_POINTS + rivalKills * RIVAL_KILL_POINTS : 0;
    }
    var points = BASE_ALLIED_POINTS;
    if (wonMatch) {
      points += WIN_BONUS_POINTS;
    }
    points += sharedKills * SHARED_KILL_POINTS;
    if (bestStandKills >= 4) {
      points += bestStandKills * STAND_KILL_BONUS;
    }
    points += clutchSaves * CLUTCH_SAVE_POINTS;
    points += coObjectives * CO_OBJECTIVE_POINTS;
    if (clutchWin) {
      points += CLUTCH_WIN_POINTS;
    }
    return points;
  }

  private static void requireNonNegative(String name, int value) {
    if (value < 0) {
      throw new IllegalArgumentException(name + " must not be negative: " + value);
    }
  }
}
