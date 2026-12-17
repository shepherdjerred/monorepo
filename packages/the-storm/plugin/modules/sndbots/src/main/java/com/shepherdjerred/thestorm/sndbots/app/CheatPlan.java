package com.shepherdjerred.thestorm.sndbots.app;

import static java.util.Objects.requireNonNull;

import com.shepherdjerred.thestorm.snd.app.BotCheats;
import com.shepherdjerred.thestorm.sndbots.domain.world.TeamId;
import java.util.Set;

/**
 * Which teams' bots cheat in one match, and which teams' bots stop helping their humans. Bots on a
 * team with no human cheat; when every team has a human, every bot cheats. {@link
 * BotCheats#noHumanHelpers()} applies to the teams that have humans. Pure.
 *
 * @param cheats the cheats frozen for the match
 * @param cheating the teams whose bots cheat
 * @param unhelped the teams whose bots neither support nor bond with their humans
 */
public record CheatPlan(BotCheats cheats, Set<TeamId> cheating, Set<TeamId> unhelped) {

  /** Nobody cheats. */
  public static final CheatPlan NONE = new CheatPlan(BotCheats.NONE, Set.of(), Set.of());

  public CheatPlan {
    requireNonNull(cheats);
    cheating = Set.copyOf(cheating);
    unhelped = Set.copyOf(unhelped);
  }

  /** The plan for {@code cheats} over {@code teams}, of which {@code withHumans} have a human. */
  public static CheatPlan of(BotCheats cheats, Set<TeamId> teams, Set<TeamId> withHumans) {
    if (!teams.containsAll(withHumans)) {
      throw new IllegalArgumentException("every team with a human must be a team of the match");
    }
    if (!cheats.any()) return NONE;
    var everyTeamHasAHuman = withHumans.containsAll(teams);
    var cheating =
        everyTeamHasAHuman
            ? teams
            : Set.copyOf(teams.stream().filter(team -> !withHumans.contains(team)).toList());
    return new CheatPlan(cheats, cheating, cheats.noHumanHelpers() ? withHumans : Set.of());
  }

  /** Whether bots on {@code team} play with superhuman levers. */
  public boolean superhuman(TeamId team) {
    return cheats.superhumanReflexes() && cheating.contains(team);
  }

  /** Whether bots on {@code team} know where enemy humans are through walls. */
  public boolean wallhacks(TeamId team) {
    return cheats.wallhacks() && cheating.contains(team);
  }

  /** Whether bots on {@code team} get the stat buffs. */
  public boolean buffed(TeamId team) {
    return cheats.statBuffs() && cheating.contains(team);
  }

  /** Whether {@link BotCheats#noHumanHelpers()} takes anything away this match. */
  public boolean helpersOff() {
    return !unhelped.isEmpty();
  }
}
