package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.core.world.SpawnTown;
import com.shepherdjerred.thestorm.towns.domain.region.AdminRegion;
import com.shepherdjerred.thestorm.towns.domain.region.Area;
import java.util.List;
import org.bukkit.Location;

/** Spawn Town is the admin region {@code spawn} in {@code towns.yml}. */
public final class SpawnTownRegion implements SpawnTown {

  static final String REGION_ID = "spawn";

  private final List<Area> areas;

  private SpawnTownRegion(List<Area> areas) {
    this.areas = List.copyOf(areas);
  }

  /** Finds the {@code spawn} admin region; a configuration without one is broken. */
  public static SpawnTownRegion of(List<AdminRegion> regions) {
    var spawn =
        regions.stream()
            .filter(region -> region.id().equals(REGION_ID))
            .findFirst()
            .orElseThrow(() ->
                new IllegalStateException(
                    "towns.yml has no admin region with id '" + REGION_ID + "' (Spawn Town)"));
    return new SpawnTownRegion(spawn.areas().all());
  }

  @Override
  public boolean contains(Location location) {
    var world = location.getWorld();
    if (world == null) {
      return false;
    }
    // Spawn Town's cuboids span the full build height; flying above or below it is still inside.
    var y = Math.clamp(location.getBlockY(), world.getMinHeight(), world.getMaxHeight() - 1);
    var name = world.getName();
    var x = location.getBlockX();
    var z = location.getBlockZ();
    return areas.stream().anyMatch(area -> area.contains(name, x, y, z));
  }
}
