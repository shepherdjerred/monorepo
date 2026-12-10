package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.adapter.paper.PaperNames;
import com.shepherdjerred.thestorm.spells.adapter.paper.Targets;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.SpellsCopy;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.geometry.Facing;
import com.shepherdjerred.thestorm.spells.domain.geometry.Shapes;
import com.shepherdjerred.thestorm.spells.domain.temporary.Replaceability;
import java.time.Duration;
import java.util.List;
import org.bukkit.Material;
import org.bukkit.block.Block;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.util.BoundingBox;

/**
 * Pillar (II): a temporary stone column erupts from the ground where the caster looks, throwing
 * whatever stands there into the air. Throwing a creature is harm, so only creatures the caster may
 * harm are thrown (at the moment they are), and the column fills only open space where the caster
 * may build; a block a creature is still in when the column rises is left open.
 */
final class Pillar implements Spell {

  private final SpellSettings.Pillar settings;
  private final Toolbox tools;
  private final Material material;

  Pillar(SpellSettings.Pillar settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
    this.material =
        PaperNames.solid(settings.material())
            .orElseThrow(() -> new IllegalStateException("pillar material " + settings.material()));
  }

  @Override
  public SpellKind kind() {
    return SpellKind.PILLAR;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var hit = tools.targets().blockInSight(caster, settings.range());
    var looked = hit.map(found -> found.getHitBlock()).orElse(null);
    var face = hit.map(found -> found.getHitBlockFace()).orElse(null);
    if (looked == null || face == null) {
      return Result.err(CastProblem.noTarget(SpellsCopy.targetBlockInSight()));
    }
    var base = ground(looked.getRelative(face));
    var column =
        Aim.blocks(
            caster.getWorld(), Shapes.wall(Aim.pos(base), Facing.NORTH, 1, settings.height()));
    var riders = riders(caster, base);
    return Aim.buildable(tools, caster, column, Replaceability.Mode.OPEN_SPACE)
        .map(blocks -> {
          var raise =
              Raise.blocks(
                  tools,
                  kind(),
                  blocks,
                  new Raise.Plan(
                      material.createBlockData(),
                      Duration.ofSeconds(settings.durationSeconds()),
                      caster::isOnline,
                      base.getLocation()));
          return new Effect() {
            @Override
            public void beforeCommit(Runnable commit, Runnable failed) {
              // Throw the riders first: the column's blocks go in a tick later, once the record is
              // stored, and skip any block a creature is still in.
              riders.forEach(rider -> tools.harm().strike(caster, rider, launch(rider)));
              raise.beforeCommit(commit, failed);
            }

            @Override
            public void apply() {
              raise.apply();
            }
          };
        });
  }

  private Harm.Blow launch(LivingEntity rider) {
    return Harm.Blow.none().withVelocity(rider.getVelocity().setY(settings.launch()));
  }

  /** Where a column rising from {@code spot} starts: the ground under it, a few blocks down. */
  private Block ground(Block spot) {
    var base = spot;
    for (var drop = 0;
        drop < settings.height() && base.getRelative(0, -1, 0).isPassable();
        drop++) {
      base = base.getRelative(0, -1, 0);
    }
    return base;
  }

  /** The creatures standing in the column the caster may affect. */
  private List<LivingEntity> riders(Player caster, Block base) {
    var box = BoundingBox.of(base).expand(0, 0, 0, 0, settings.height() + 1.0, 0);
    var standing =
        base
            .getWorld()
            .getNearbyEntities(
                box, entity -> tools.targets().affectable(caster, entity, Targets.Mode.EFFECT))
            .stream()
            .map(LivingEntity.class::cast)
            .toList();
    return tools.guard().creatures(caster, standing).allowed();
  }
}
