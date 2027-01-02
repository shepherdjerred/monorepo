package com.shepherdjerred.thestorm.landmarks.domain.step;

import com.shepherdjerred.thestorm.landmarks.domain.Checks;
import java.time.Duration;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** Defeat every wave. */
public record Waves(String id, Ground ground, Pools pools, Horde horde) implements Step {
  /** Spots where a pool of sap may open. */
  public static final String POOL = "pool";

  @Override
  public Set<String> spots() {
    var needed = new HashSet<String>();
    needed.add(ground.centre());
    for (var wave : horde.waves()) {
      if (wave.pools() > 0) needed.add(POOL);
      wave.groups().forEach(group -> needed.addAll(group.from()));
    }
    return Set.copyOf(needed);
  }

  /**
   * Pools that heal the mobs in them until a player has closed them.
   *
   * @param share of a mob's health every second
   * @param close how long a player must stand in one to close it
   */
  public record Pools(double share, double radius, Duration close) {
    public Pools {
      Checks.share("share", share);
      Checks.positive("radius", radius);
      Checks.positive("close", close);
    }
  }

  /**
   * All waves and the mobs in them.
   *
   * @param pause before each wave
   */
  public record Horde(Duration pause, Map<String, MobSpec> mobs, List<Wave> waves) {
    public Horde {
      mobs = Map.copyOf(mobs);
      waves = List.copyOf(waves);
      Checks.that(!waves.isEmpty(), "a horde needs a wave");
      for (var wave : waves) {
        for (var group : wave.groups()) {
          Checks.that(mobs.containsKey(group.mob()), "no mob is called " + group.mob());
        }
      }
      for (var mob : mobs.values()) {
        if (mob.trait() instanceof Trait.Brooding(var _, var young, var _)) {
          Checks.that(mobs.containsKey(young), "no mob is called " + young);
        }
      }
    }
  }

  /**
   * One wave.
   *
   * @param name names what is new in the copy file
   * @param pools how many pools of sap open with it
   */
  public record Wave(String name, int pools, List<Group> groups) {
    public Wave {
      groups = List.copyOf(groups);
      Checks.that(pools >= 0, "pools must not be negative");
      Checks.that(!groups.isEmpty(), "a wave needs mobs");
    }
  }

  /**
   * Some mobs of one kind in a wave.
   *
   * @param count for one player
   * @param from the named spots they come out of, taken in turn
   */
  public record Group(String mob, int count, List<String> from) {
    public Group {
      from = List.copyOf(from);
      Checks.that(count >= 1 && count <= 20, "count must be 1 to 20: " + count);
      Checks.that(!from.isEmpty(), "a group comes from somewhere");
    }
  }
}
