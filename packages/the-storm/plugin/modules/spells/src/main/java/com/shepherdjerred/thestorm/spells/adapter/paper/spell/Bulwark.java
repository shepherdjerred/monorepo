package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.PaperNames;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.SpellsCopy;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.geometry.Arcs;
import com.shepherdjerred.thestorm.spells.domain.geometry.Facing;
import com.shepherdjerred.thestorm.spells.domain.temporary.Replaceability;
import java.time.Duration;
import java.util.List;
import org.bukkit.Material;
import org.bukkit.block.Block;
import org.bukkit.entity.Player;

/**
 * Bulwark (III): a curved stone rampart rises where the caster looks, its ends bending back around
 * them. It fills only open space in land they may build on, never where a creature stands, and
 * always reverts.
 */
final class Bulwark implements Spell {

  private final SpellSettings.Rampart settings;
  private final Toolbox tools;
  private final Material material;

  Bulwark(SpellSettings.Rampart settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
    this.material =
        PaperNames.solid(settings.material())
            .orElseThrow(
                () -> new IllegalStateException("bulwark material " + settings.material()));
  }

  @Override
  public SpellKind kind() {
    return SpellKind.BULWARK;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var hit = tools.targets().blockInSight(caster, settings.range());
    if (hit.isEmpty()) {
      return Result.err(CastProblem.noTarget(SpellsCopy.targetBlockInSight()));
    }
    var face = hit.get().getHitBlockFace();
    var hitBlock = hit.get().getHitBlock();
    if (hitBlock == null || face == null) {
      return Result.err(CastProblem.noTarget(SpellsCopy.targetBlockInSight()));
    }
    var positions =
        Arcs.rampart(
            Aim.pos(hitBlock.getRelative(face)),
            Facing.fromYaw(Magic.at(caster).getYaw()),
            settings.width(),
            settings.height());
    return Aim.buildable(
            tools, caster, Aim.blocks(caster.getWorld(), positions), Replaceability.Mode.OPEN_SPACE)
        .map(blocks -> raise(blocks, hitBlock));
  }

  private Effect raise(List<Block> blocks, Block anchor) {
    return new Effect() {
      @Override
      public void beforeCommit(Runnable commit, Runnable failed) {
        tools
            .blocks()
            .place(
                blocks,
                material.createBlockData(),
                Duration.ofSeconds(settings.durationSeconds()),
                saved -> (saved ? commit : failed).run());
      }

      @Override
      public void apply() {
        blocks.forEach(
            stone -> tools.fx().burst(kind(), stone.getLocation().add(0.5, 0.5, 0.5), 3, 0.3));
        tools.fx().sound(kind(), anchor.getLocation());
      }
    };
  }
}
