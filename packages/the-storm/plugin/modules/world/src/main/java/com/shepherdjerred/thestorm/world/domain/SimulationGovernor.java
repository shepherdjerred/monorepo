package com.shepherdjerred.thestorm.world.domain;

import java.time.Duration;
import java.time.Instant;
import org.jspecify.annotations.Nullable;

/**
 * Steps one survival level between vanilla and today's ceilings. The mean tick time is the only
 * signal. An empty set of governed worlds climbs back without waiting out a cool streak. This type
 * does not touch worlds.
 */
public final class SimulationGovernor {

  public static final int FLOOR = 0;
  public static final int CEILING = 5;

  /** A mean tick above this, held for {@link #HOT_FOR}, steps toward vanilla. */
  public static final double HOT_MILLISECONDS = 45;

  /** A mean tick below this, held for {@link #COOL_FOR}, steps toward today's ceilings. */
  public static final double COOL_MILLISECONDS = 30;

  public static final Duration HOT_FOR = Duration.ofSeconds(60);
  public static final Duration COOL_FOR = Duration.ofMinutes(3);

  /** At most one step, in either direction, per minute. An empty server uses the same gap. */
  public static final Duration STEP_GAP = Duration.ofSeconds(60);

  /** Simulation distance and the per-player monster and animal caps for one level. */
  public record Limits(int simulationDistance, int monsters, int animals) {}

  /** Independent trial switches, both off unless the operator enables them. */
  public record EmergencySettings(boolean simulationDistance, boolean monsterCap) {
    public static final EmergencySettings OFF = new EmergencySettings(false, false);
  }

  private static final double EMERGENCY_HOT_MILLISECONDS = 50;
  private static final int EMERGENCY_SIMULATION_DISTANCE = 8;
  private static final int EMERGENCY_MONSTER_CAP = 50;

  private static final Limits[] LEVELS = {
    new Limits(10, 70, 10),
    new Limits(11, 96, 18),
    new Limits(12, 122, 26),
    new Limits(13, 148, 34),
    new Limits(14, 174, 42),
    new Limits(15, 200, 50),
  };

  private int level = CEILING;
  private @Nullable Instant hotSince;
  private @Nullable Instant coolSince;
  private @Nullable Instant lastStep;
  private final EmergencyTrial emergencyDistance = new EmergencyTrial();
  private final EmergencyTrial emergencyMonsters = new EmergencyTrial();

  public int level() {
    return level;
  }

  public Limits limits() {
    var normal = limits(level);
    if (!emergencyDistance.active && !emergencyMonsters.active) {
      return normal;
    }
    return new Limits(
        emergencyDistance.active ? EMERGENCY_SIMULATION_DISTANCE : normal.simulationDistance(),
        emergencyMonsters.active ? EMERGENCY_MONSTER_CAP : normal.monsters(),
        normal.animals());
  }

  public static Limits limits(int index) {
    if (index < FLOOR || index > CEILING) {
      throw new IllegalArgumentException("level " + index);
    }
    return LEVELS[index];
  }

  /** Today's ceilings, which a restart, a disabled flag, or plugin shutdown also restore. */
  public void restoreCeiling() {
    level = CEILING;
    hotSince = null;
    coolSince = null;
    lastStep = null;
    emergencyDistance.clear();
    emergencyMonsters.clear();
  }

  /**
   * One sample. {@code humans} is whether a person is on a governed world. Returns the level after
   * the sample. Inside the band, the level holds and both streaks clear.
   */
  public int observe(Instant now, double meanTickMilliseconds, boolean humans) {
    return observe(now, meanTickMilliseconds, humans, EmergencySettings.OFF);
  }

  /**
   * Run the normal governor unless an emergency trial is holding the floor. The sample that reaches
   * the floor is the earliest possible start of an emergency hot streak.
   */
  public int observe(
      Instant now, double meanTickMilliseconds, boolean humans, EmergencySettings settings) {
    if (!emergencyDistance.active && !emergencyMonsters.active) {
      observeNormal(now, meanTickMilliseconds, humans);
    }
    var atOccupiedFloor = level == FLOOR && humans;
    emergencyDistance.observe(
        now, meanTickMilliseconds, atOccupiedFloor && settings.simulationDistance());
    emergencyMonsters.observe(now, meanTickMilliseconds, atOccupiedFloor && settings.monsterCap());
    return level;
  }

  private void observeNormal(Instant now, double meanTickMilliseconds, boolean humans) {
    if (!humans) {
      observeEmpty(now);
      return;
    }
    if (meanTickMilliseconds > HOT_MILLISECONDS) {
      coolSince = null;
      if (hotSince == null) {
        hotSince = now;
      }
      if (level > FLOOR && held(hotSince, now, HOT_FOR) && gapElapsed(now)) {
        step(-1, now);
      }
      return;
    }
    if (meanTickMilliseconds < COOL_MILLISECONDS) {
      hotSince = null;
      if (coolSince == null) {
        coolSince = now;
      }
      if (level < CEILING && held(coolSince, now, COOL_FOR) && gapElapsed(now)) {
        step(1, now);
      }
      return;
    }
    hotSince = null;
    coolSince = null;
  }

  /** Nobody is on a governed world, so tick time does not matter. */
  private void observeEmpty(Instant now) {
    hotSince = null;
    coolSince = null;
    if (level < CEILING && gapElapsed(now)) {
      step(1, now);
    }
  }

  private static boolean held(Instant since, Instant now, Duration dwell) {
    return !now.isBefore(since.plus(dwell));
  }

  private boolean gapElapsed(Instant now) {
    return lastStep == null || !now.isBefore(lastStep.plus(STEP_GAP));
  }

  private void step(int delta, Instant now) {
    level += delta;
    lastStep = now;
  }

  private static final class EmergencyTrial {
    private boolean active;
    private @Nullable Instant hotSince;
    private @Nullable Instant coolSince;

    void observe(Instant now, double meanTickMilliseconds, boolean eligible) {
      if (!eligible) {
        clear();
      } else if (active) {
        observeRecovery(now, meanTickMilliseconds);
      } else if (meanTickMilliseconds > EMERGENCY_HOT_MILLISECONDS) {
        if (hotSince == null) {
          hotSince = now;
        }
        active = held(hotSince, now, HOT_FOR);
      } else {
        hotSince = null;
      }
    }

    private void observeRecovery(Instant now, double meanTickMilliseconds) {
      if (meanTickMilliseconds < COOL_MILLISECONDS) {
        if (coolSince == null) {
          coolSince = now;
        }
        if (held(coolSince, now, COOL_FOR)) {
          clear();
        }
      } else {
        coolSince = null;
      }
    }

    void clear() {
      active = false;
      hotSince = null;
      coolSince = null;
    }
  }
}
