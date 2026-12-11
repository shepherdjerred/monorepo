package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.domain.SpellsCopy;
import com.shepherdjerred.thestorm.spells.domain.geometry.StormSky;
import org.bukkit.Location;
import org.bukkit.entity.Player;

/** Aiming and weather shared by spells that land where the caster looks or need rain. */
final class Sights {

  private Sights() {}

  /**
   * Where the caster's spell lands: the creature in sight, else the point on the block in sight,
   * within {@code range}; refuses when there is neither.
   */
  static Result<Location, CastProblem> point(Toolbox tools, Player caster, double range) {
    var creature = tools.targets().inSight(caster, range);
    if (creature.isPresent()) {
      return Result.ok(creature.get().getLocation());
    }
    return tools
        .targets()
        .blockInSight(caster, range)
        .map(hit -> hit.getHitPosition().toLocation(caster.getWorld()))
        .<Result<Location, CastProblem>>map(Result::ok)
        .orElseGet(() -> Result.err(CastProblem.noTarget(SpellsCopy.targetPlaceInSight())));
  }

  /** True when rain is falling on {@code where}: a storm, an open sky and a rainy biome. */
  static boolean raining(Location where) {
    var world = where.getWorld();
    var block = where.getBlock();
    var openSky = world.getHighestBlockYAt(block.getX(), block.getZ()) <= block.getY();
    return StormSky.rainsOn(world.hasStorm(), openSky, block.getTemperature());
  }
}
