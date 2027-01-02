package com.shepherdjerred.thestorm.skygear.domain;

import java.time.Duration;
import java.util.Arrays;
import java.util.EnumSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.function.Predicate;
import java.util.stream.Collectors;

/** {@code skygear.json}: every number of the movement items. */
public record GearConfig(Skylands skylands, Movement movement, Building building, Goods goods) {

  private static final String VANILLA = "minecraft:";

  /** What happens only in the Skylands world. */
  public record Skylands(String world, Glass glass, MobDrops mobs, FlightLimits flight) {}

  /**
   * Skyglass from a glass block the world generated.
   *
   * @param block the block's material key
   * @param least the fewest one block gives
   * @param most the most one block gives without Fortune
   * @param perFortune the most each level of Fortune adds
   */
  public record Glass(String block, int least, int most, int perFortune) {
    public Glass {
      vanilla(block);
      require(least >= 1 && most >= least && perFortune >= 0, "glass amounts are out of order");
    }
  }

  /** Movement items that only move their holder. */
  public record Movement(Charm charm, Map<GearKind, Hook> hooks, Pull pull, Updraft updraft) {
    public Movement {
      hooks = Map.copyOf(hooks);
      covers(hooks.keySet(), GearKind::isHook, "hooks");
    }
  }

  public record Charm(Duration recharge) {
    public Charm {
      positive(recharge, "charm recharge");
    }
  }

  public record Hook(int range, Duration recharge) {
    public Hook {
      require(range >= 1 && range <= 64, "a hook reaches 1 to 64 blocks");
      positive(recharge, "hook recharge");
    }
  }

  /**
   * How a hook pulls.
   *
   * @param speed blocks a tick
   * @param arrive the distance in blocks that counts as there
   * @param longest the longest pull
   * @param softLanding how long after letting go a landing does not hurt
   */
  public record Pull(double speed, double arrive, Duration longest, Duration softLanding) {
    public Pull {
      require(speed > 0 && speed <= 2.5, "a hook pulls at most 2.5 blocks a tick");
      require(arrive >= speed / 2, "a hook must be able to arrive");
      positive(longest, "longest pull");
      positive(softLanding, "soft landing");
    }
  }

  /**
   * A column of rising air.
   *
   * @param height blocks above its source
   * @param radius blocks around its middle
   * @param rise how fast it lifts
   * @param jar the throwable one
   */
  public record Updraft(int height, double radius, Rise rise, Jar jar) {
    public Updraft {
      require(height >= 4 && height <= 64, "an updraft is 4 to 64 blocks high");
      require(radius >= 0.5 && radius <= 4, "an updraft is half a block to 4 blocks wide");
    }
  }

  /**
   * How an updraft lifts.
   *
   * @param level the level of Levitation on a walker, 0.9 blocks a second each
   * @param glide blocks a tick added to a glider's climb, each tick
   */
  public record Rise(int level, double glide) {
    public Rise {
      require(level >= 1 && level <= 20 && glide > 0 && glide <= 0.5, "updraft rise is too strong");
    }
  }

  public record Jar(Duration life, int reach) {
    public Jar {
      positive(life, "jar life");
      require(reach >= 1 && reach <= 32, "a jar flies 1 to 32 blocks");
    }
  }

  /** Movement items that become blocks. */
  public record Building(Map<GearKind, Integer> bridges, BridgeParts parts, Vents vents) {
    public Building {
      bridges = Map.copyOf(bridges);
      covers(bridges.keySet(), GearKind::isBridge, "bridges");
      require(
          bridges.values().stream().allMatch(span -> span >= 1 && span <= 64),
          "a bridge spans 1 to 64 blocks");
    }
  }

  /** The slab and the fence a bridge is made of. */
  public record BridgeParts(String slab, String fence) {
    public BridgeParts {
      vanilla(slab);
      vanilla(fence);
      require(slab.endsWith("_slab") && fence.endsWith("_fence"), "a bridge is slabs and fences");
    }
  }

  public record Vents(String block, int perPlayer, int apart) {
    public Vents {
      vanilla(block);
      require(perPlayer >= 1 && apart >= 1, "vent limits must be positive");
    }
  }

  /** What the items look like and what they cost. */
  public record Goods(Map<GearKind, Look> looks, List<Trade> trades) {
    public Goods {
      looks = Map.copyOf(looks);
      trades = List.copyOf(trades);
      covers(looks.keySet(), kind -> true, "looks");
      require(!trades.isEmpty() && trades.size() <= 28, "the Skywright offers 1 to 28 trades");
      for (var trade : trades) {
        for (var cost : trade.costs()) {
          cost.gear()
              .filter(GearKind::isDeployed)
              .ifPresent(kind -> {
                throw new IllegalArgumentException(
                    "a built item has a serial number and cannot be a price: " + kind);
              });
        }
      }
    }
  }

  /** The vanilla model an item borrows, its stack size and whether it shines. */
  public record Look(String model, int stack, boolean glint) {
    public Look {
      vanilla(model);
      require(stack >= 1 && stack <= 64, "a stack holds 1 to 64");
    }
  }

  public record Trade(GearKind gives, int amount, List<Cost> costs) {
    public Trade {
      costs = List.copyOf(costs);
      require(amount >= 1 && amount <= 64 && !costs.isEmpty(), "a trade gives and takes something");
      require(
          costs.stream().map(Cost::item).distinct().count() == costs.size(),
          "a trade names a price twice: " + gives);
      require(!gives.isDeployed() || amount == 1, "a built item is traded one at a time");
    }
  }

  /**
   * One thing a trade costs.
   *
   * @param item a {@link GearKind} in capitals, or a vanilla item such as {@code
   *     minecraft:iron_ingot}
   */
  public record Cost(String item, int count) {
    public Cost {
      require(count >= 1 && count <= 256, "a price is 1 to 256 of an item");
      if (!item.startsWith(VANILLA)) {
        var _ = GearKind.valueOf(item);
      }
    }

    /** The custom item it asks for, or empty when it asks for a vanilla one. */
    public Optional<GearKind> gear() {
      return item.startsWith(VANILLA) ? Optional.empty() : Optional.of(GearKind.valueOf(item));
    }
  }

  private static void covers(Set<GearKind> named, Predicate<GearKind> wanted, String what) {
    var expected =
        Arrays.stream(GearKind.values())
            .filter(wanted)
            .collect(Collectors.toCollection(() -> EnumSet.noneOf(GearKind.class)));
    require(named.equals(expected), what + " must name exactly " + expected);
  }

  private static void positive(Duration duration, String what) {
    require(duration.isPositive(), what + " must be positive");
  }

  private static void vanilla(String key) {
    require(key.matches(VANILLA + "[a-z0-9_]+"), "not a vanilla key: " + key);
  }

  private static void require(boolean holds, String message) {
    if (!holds) {
      throw new IllegalArgumentException(message);
    }
  }
}
