package com.shepherdjerred.thestorm.skylands.adapter.paper.isles;

import com.shepherdjerred.thestorm.skylands.domain.isles.Isles;
import com.shepherdjerred.thestorm.skylands.domain.isles.Life;
import com.shepherdjerred.thestorm.skylands.domain.isles.Spot;
import java.util.Random;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.entity.Bee;
import org.bukkit.entity.Cod;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Salmon;
import org.bukkit.entity.TropicalFish;
import org.bukkit.entity.Villager;
import org.bukkit.event.entity.CreatureSpawnEvent.SpawnReason;
import org.bukkit.generator.BlockPopulator;
import org.bukkit.generator.LimitedRegion;
import org.bukkit.generator.WorldInfo;

/** Adds what only the server can make: trees of its own shapes, villagers, bees and fish. */
final class IslesPopulation extends BlockPopulator {
  private static final int SWARM = 6;
  private static final int SHOAL = 4;

  /** How far up to look for open air before a hive. */
  private static final int RISE = 15;

  private final Life life;
  private final IslesTrees trees;

  IslesPopulation(Isles isles, IslesTrees trees) {
    life = isles.life();
    this.trees = trees;
  }

  @Override
  public void populate(WorldInfo info, Random random, int cx, int cz, LimitedRegion region) {
    var shoal = life.shoal(cx, cz);
    if (shoal != null && type(region, shoal.at()) == Material.WATER) {
      spawn(region, middle(shoal.at()), kind(shoal.fish()), SHOAL);
    }
    for (var at : life.people(cx, cz)) spawn(region, middle(at), Villager.class, 1);
    for (var hive : life.hives(cx, cz)) {
      var y = hive.y();
      while (y < hive.y() + RISE && !region.getType(hive.x(), y, hive.z()).isAir()) y++;
      spawn(region, middle(new Spot(hive.x(), y, hive.z())), Bee.class, SWARM);
    }
    trees.grow(region, cx, cz);
  }

  private static Material type(LimitedRegion region, Spot at) {
    return region.getType(at.x(), at.y(), at.z());
  }

  private static Class<? extends Mob> kind(Life.Fish fish) {
    return switch (fish) {
      case COD -> Cod.class;
      case SALMON -> Salmon.class;
      case TROPICAL_FISH -> TropicalFish.class;
    };
  }

  private static Location middle(Spot at) {
    return new Location(null, at.x() + .5, at.y(), at.z() + .5);
  }

  /** Lets some creatures out that never despawn. */
  static void spawn(LimitedRegion region, Location where, Class<? extends Mob> kind, int count) {
    for (var k = 0; k < count; k++) {
      region.spawn(
          where,
          kind,
          SpawnReason.CUSTOM,
          e -> {
            e.setPersistent(true);
            e.setPersistenceRequired(true);
          });
    }
  }
}
