package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.PaperNames;
import com.shepherdjerred.thestorm.spells.adapter.paper.TemporaryBlocks;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.temporary.Replaceability;
import java.time.Duration;
import java.util.List;
import org.bukkit.Material;
import org.bukkit.block.Block;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;

/**
 * Snare (I): a cobweb grows at the feet of the creature in sight for a few seconds. Trapping is
 * harm, so the caster must be allowed to harm the target, and the web only fills open space where
 * the caster may build. The web is a passable temporary block: it may share the block with the
 * creature, and it always reverts.
 */
final class Snare implements Spell {

  private final SpellSettings.Snare settings;
  private final Toolbox tools;
  private final Material web;

  Snare(SpellSettings.Snare settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
    this.web =
        PaperNames.passable(settings.material())
            .orElseThrow(() -> new IllegalStateException("snare material " + settings.material()));
  }

  @Override
  public SpellKind kind() {
    return SpellKind.SNARE;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    return Aim.creatureEffect(tools, caster, settings.range())
        .flatMap(target -> {
          var feet = target.getLocation().getBlock();
          return Aim.passable(tools, caster, List.of(feet), Replaceability.Mode.OPEN_SPACE)
              .map(blocks -> snare(caster, target, feet, blocks));
        });
  }

  private Effect snare(Player caster, LivingEntity target, Block feet, List<Block> blocks) {
    return new Effect() {
      @Override
      public void beforeCommit(Runnable commit, Runnable failed) {
        if (!stillThere(caster, target, feet)) {
          failed.run();
          return;
        }
        tools
            .blocks()
            .placePassable(
                blocks,
                web.createBlockData(),
                Duration.ofSeconds(settings.durationSeconds()),
                new TemporaryBlocks.GuardedPlacement(
                    () -> stillThere(caster, target, feet),
                    saved -> {
                      if (saved) {
                        tools.harm().breakStealth(caster);
                        commit.run();
                      } else {
                        failed.run();
                      }
                    }));
      }

      @Override
      public void apply() {
        tools.fx().line(kind(), caster.getEyeLocation(), Magic.chest(target));
        tools.fx().cast(kind(), feet.getLocation().add(0.5, 0.5, 0.5));
      }
    };
  }

  /** The target is still where it stood and the caster may still trap it. */
  private boolean stillThere(Player caster, LivingEntity target, Block feet) {
    return target.isValid()
        && !target.isDead()
        && target.getLocation().getBlock().equals(feet)
        && tools.harm().denial(caster, target).isEmpty();
  }
}
