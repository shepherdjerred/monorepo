package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.protection.ProtectedAction;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.PaperNames;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.SpellsCopy;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.geometry.Facing;
import com.shepherdjerred.thestorm.spells.domain.temporary.Replaceability;
import java.time.Duration;
import java.util.HashSet;
import java.util.stream.IntStream;
import org.bukkit.entity.Player;

/** Extends a temporary walkway forward at the same height as the block under the caster. */
record Bridge(SpellSettings.TemporaryRun settings, Toolbox tools) implements Spell {

  @Override
  public SpellKind kind() {
    return SpellKind.BRIDGE;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var at = Magic.at(caster);
    var below = Aim.pos(at.getBlock()).below();
    var facing = Facing.fromYaw(at.getYaw());
    var world = at.getWorld();
    if (below.y() < world.getMinHeight()) {
      return Result.err(CastProblem.noTarget(SpellsCopy.targetOpenSpace()));
    }
    var positions =
        IntStream.rangeClosed(1, settings.length())
            .mapToObj(step -> below.offset(step * facing.dx(), 0, step * facing.dz()))
            .takeWhile(pos -> world.isChunkLoaded(pos.x() >> 4, pos.z() >> 4))
            .toList();
    var candidates = Aim.blocks(world, positions);
    return Aim.buildable(tools, caster, candidates, Replaceability.Mode.OPEN_SPACE)
        .flatMap(allowed -> {
          var permitted = new HashSet<>(allowed);
          var run = candidates.stream().takeWhile(permitted::contains).toList();
          if (run.isEmpty()) {
            return Result.err(CastProblem.noTarget(SpellsCopy.targetOpenSpace()));
          }
          var material = PaperNames.solid(settings.material()).orElseThrow();
          return Result.ok(
              Raise.blocks(
                  tools,
                  kind(),
                  run,
                  new Raise.Plan(
                      material.createBlockData(),
                      Duration.ofSeconds(settings.durationSeconds()),
                      () ->
                          caster.isOnline()
                              && caster.getWorld().equals(world)
                              && tools
                                  .guard()
                                  .blocks(caster, ProtectedAction.BUILD, run)
                                  .firstDenial()
                                  .isEmpty(),
                      at)));
        });
  }
}
