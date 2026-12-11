package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.protection.ProtectedAction;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.PaperNames;
import com.shepherdjerred.thestorm.spells.adapter.paper.Teleports;
import com.shepherdjerred.thestorm.spells.adapter.paper.TemporaryBlocks;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.SpellsCopy;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.geometry.Footing;
import java.time.Duration;
import java.util.List;
import java.util.stream.IntStream;
import org.bukkit.Location;
import org.bukkit.block.Block;
import org.bukkit.entity.Player;

/** Raises a temporary column under the caster. Refuses if the column or its top is obstructed. */
record Scaffold(SpellSettings.TemporaryRun settings, Toolbox tools) implements Spell {

  @Override
  public SpellKind kind() {
    return SpellKind.SCAFFOLD;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var at = Magic.at(caster);
    var feet = Aim.pos(at.getBlock());
    var top = at.clone().add(0, settings.length(), 0);
    if (!headroom(caster, top)) {
      return Result.err(CastProblem.noTarget(SpellsCopy.targetOpenSpace()));
    }
    var blocks =
        Aim.blocks(
            at.getWorld(),
            IntStream.range(0, settings.length()).mapToObj(up -> feet.offset(0, up, 0)).toList());
    var denied =
        tools
            .guard()
            .blocks(caster, ProtectedAction.BUILD, blocks)
            .firstDenial()
            .or(() -> tools.guard().denial(caster, ProtectedAction.TELEPORT_INTO, top));
    if (denied.isPresent()) {
      return Result.err(new CastProblem.Protected(denied.get()));
    }
    if (tools.blocks().eligibleForLift(blocks, caster).size() != blocks.size()) {
      return Result.err(CastProblem.noTarget(SpellsCopy.targetOpenSpace()));
    }
    return Result.ok(raise(caster, at, top, blocks));
  }

  private Effect raise(Player caster, Location start, Location top, List<Block> blocks) {
    var material = PaperNames.solid(settings.material()).orElseThrow();
    return new Effect() {
      @Override
      public void beforeCommit(Runnable commit, Runnable failed) {
        tools
            .blocks()
            .placeForLift(
                blocks,
                material.createBlockData(),
                Duration.ofSeconds(settings.durationSeconds()),
                new TemporaryBlocks.Lift(
                    caster,
                    () -> clearToLift(caster, start, top, blocks),
                    () -> Teleports.teleport(caster, top),
                    saved -> {
                      if (saved) {
                        commit.run();
                      } else {
                        failed.run();
                      }
                    }));
      }

      @Override
      public void apply() {
        tools.fx().cast(kind(), top);
      }
    };
  }

  private boolean clearToLift(Player caster, Location start, Location top, List<Block> blocks) {
    return Aim.mayPlace(tools, caster, blocks)
        && Magic.at(caster).distanceSquared(start) < 0.25
        && headroom(caster, top)
        && tools.guard().denial(caster, ProtectedAction.TELEPORT_INTO, top).isEmpty();
  }

  private static boolean headroom(Player caster, Location at) {
    var probe = Teleports.probe(at.getWorld());
    var feet = Aim.pos(at.getBlock());
    if (probe.at(feet) != Footing.OPEN || probe.at(feet.offset(0, 1, 0)) != Footing.OPEN) {
      return false;
    }
    var offset = at.toVector().subtract(Magic.at(caster).toVector());
    return Teleports.clearBody(at.getWorld(), caster.getBoundingBox().shift(offset));
  }
}
