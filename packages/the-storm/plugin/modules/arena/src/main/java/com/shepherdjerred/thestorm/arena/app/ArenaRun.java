package com.shepherdjerred.thestorm.arena.app;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * One finished run of any arena, with what each human fighter did in it. Runs an admin, a failure
 * or a shutdown stopped, and survival practice runs, are never finished runs.
 *
 * @param id the run's own id, new for every run
 * @param arena where it was
 * @param course when it was and how it went
 * @param fighters every human who fought, in join order, however they left
 */
public record ArenaRun(UUID id, Arena arena, Course course, List<Fighter> fighters) {

  /** The rules an arena plays by. */
  public enum Mode {
    /** A finite list of waves: the Colosseum. */
    CLASSIC,
    /** Endless rounds: Settlement and Rustworks. */
    SURVIVAL
  }

  /** An arena, and the rules it plays by. */
  public record Arena(String id, Mode mode) {}

  /** How a run ended. */
  public enum Ending {
    /** The final wave was cleared. Survival has no final wave. */
    WON,
    /**
     * Any other finish with nobody standing, such as the last one standing leaving a fallen
     * teammate who waits for the next round. A lost classic run always ends this way.
     */
    FALLEN,
    /** A survival arena emptied, and the last one out was alive. */
    LEFT
  }

  /**
   * When a run was and how it went.
   *
   * @param startedAt when the fighters went in
   * @param endedAt when the last fighter was out
   * @param ending how it ended
   * @param districtsOpened districts bought open, in order; none in classic
   */
  public record Course(
      Instant startedAt, Instant endedAt, Ending ending, List<String> districtsOpened) {
    public Course {
      districtsOpened = List.copyOf(districtsOpened);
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

  public boolean victory() {
    return course.ending() == Ending.WON;
  }

  /** The furthest wave or round anyone reached. */
  public int furthest() {
    return fighters.stream().mapToInt(fighter -> fighter.combat().reached()).max().orElseThrow();
  }

  /**
   * One fighter's run.
   *
   * @param who the player and their class
   * @param combat how they fought
   * @param earned what it brought them
   * @param progress what they built up during a survival run; nothing in classic
   */
  public record Fighter(Who who, Combat combat, Earned earned, Progress progress) {}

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
   * @param reached the furthest wave or round they were in for
   * @param kills enemies the arena credited to them: the last hit in classic arenas, and everyone
   *     who is paid a bounty for the enemy in survival
   * @param deathCauses times they were out of the fight, by what did it; a survival down that a
   *     teammate revived, or that a self-revive spent, is not a death
   */
  public record Combat(int reached, int kills, Map<String, Integer> deathCauses) {
    public Combat {
      deathCauses = Map.copyOf(deathCauses);
    }

    public int deaths() {
      return deathCauses.values().stream().mapToInt(Integer::intValue).sum();
    }
  }

  /**
   * What a run brought a fighter.
   *
   * @param crystals crystals the run paid them, daily milestone bonuses included
   * @param vaults daily milestone bonuses the run paid them
   * @param emeralds survival emeralds they earned from bounties; run money, gone when it ends
   * @param survivalXp permanent survival XP they earned
   */
  public record Earned(long crystals, int vaults, int emeralds, long survivalXp) {}

  /**
   * What a fighter built up during a survival run. All of it is gone when the run ends.
   *
   * @param purchases what they bought with emeralds; only uses they paid for are in it
   * @param talents class choices they made
   */
  public record Progress(Map<EmeraldUse, Purchases> purchases, int talents) {
    public static final Progress NONE = new Progress(Map.of(), 0);

    public Progress {
      purchases = Map.copyOf(purchases);
    }

    /** What they bought for {@code use}. */
    public Purchases bought(EmeraldUse use) {
      return purchases.getOrDefault(use, Purchases.NONE);
    }
  }

  /** How often something was bought, and for how many emeralds in all. */
  public record Purchases(int times, long emeralds) {
    public static final Purchases NONE = new Purchases(0, 0);

    Purchases and(int price) {
      return new Purchases(times + 1, emeralds + price);
    }
  }
}
