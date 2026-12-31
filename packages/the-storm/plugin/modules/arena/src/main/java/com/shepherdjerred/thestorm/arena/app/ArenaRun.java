package com.shepherdjerred.thestorm.arena.app;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * One finished run of any arena, with what each human fighter did in it. Runs an admin, a failure
 * or a shutdown stopped, and survival practice runs, are never finished runs.
 *
 * @param arena where it was
 * @param time when it was
 * @param victory whether the final wave was cleared; survival has no final wave
 * @param fighters every human who fought, in join order, however they left
 */
public record ArenaRun(Arena arena, Time time, boolean victory, List<Fighter> fighters) {

  /** The rules an arena plays by. */
  public enum Mode {
    /** A finite list of waves: the Colosseum. */
    CLASSIC,
    /** Endless rounds: Settlement and Rustworks. */
    SURVIVAL
  }

  /** An arena, and the rules it plays by. */
  public record Arena(String id, Mode mode) {}

  /**
   * When a run was.
   *
   * @param startedAt when the fighters went in
   * @param endedAt when the last fighter was out
   */
  public record Time(Instant startedAt, Instant endedAt) {
    public Time {
      if (endedAt.isBefore(startedAt)) {
        throw new IllegalArgumentException("a run cannot end before it starts");
      }
    }
  }

  public ArenaRun {
    fighters = List.copyOf(fighters);
    if (fighters.isEmpty()) {
      throw new IllegalArgumentException("a finished run needs a fighter");
    }
  }

  /** The furthest wave or round anyone reached. */
  public int furthest() {
    return fighters.stream().mapToInt(Fighter::reached).max().orElseThrow();
  }

  /**
   * One fighter's run.
   *
   * @param who the player and their class
   * @param reached the furthest wave or round they were in for
   * @param combat how they fought
   * @param earned what it brought them
   */
  public record Fighter(Who who, int reached, Combat combat, Earned earned) {}

  /**
   * A fighter.
   *
   * @param id the player
   * @param name their name
   * @param arenaClass the class they played, or empty in an arena without classes
   */
  public record Who(UUID id, String name, Optional<String> arenaClass) {}

  /**
   * How a fighter fought.
   *
   * @param kills enemies the arena credited to them: the last hit in classic arenas, and everyone
   *     who is paid a bounty for the enemy in survival
   * @param deaths times they were out of the fight; a survival down that a teammate revived, or
   *     that a self-revive spent, is not a death
   */
  public record Combat(int kills, int deaths) {}

  /**
   * What a run brought a fighter.
   *
   * @param crystals crystals the run paid them, daily milestone bonuses included
   * @param vaults daily milestone bonuses the run paid them
   * @param emeralds survival emeralds they earned from bounties; run money, gone when it ends
   * @param survivalXp permanent survival XP they earned
   */
  public record Earned(long crystals, int vaults, int emeralds, long survivalXp) {}
}
