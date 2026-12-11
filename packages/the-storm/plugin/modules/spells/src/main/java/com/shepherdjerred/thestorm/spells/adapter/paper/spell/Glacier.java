package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.protection.ProtectedAction;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Auras;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.adapter.paper.PaperNames;
import com.shepherdjerred.thestorm.spells.adapter.paper.Targets;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.geometry.BlockPos;
import com.shepherdjerred.thestorm.spells.domain.geometry.Facing;
import com.shepherdjerred.thestorm.spells.domain.geometry.Shapes;
import com.shepherdjerred.thestorm.spells.domain.temporary.Replaceability;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import org.bukkit.potion.PotionEffectType;
import org.bukkit.util.Vector;

/**
 * Glacier (IV): a wall of ice grinds forward the way the caster faces, a block at a time. Each
 * slice fills only open space on land the caster may build on, never where a creature stands, and
 * melts back soon after; every creature in a slice's way that the caster may affect is frozen and
 * shoved ahead of it.
 */
final class Glacier implements Spell {

  /** Five slices a second. */
  private static final Duration PULSE = Duration.ofMillis(200);

  private static final int SLOWNESS = 2;

  private static final double SHOVE = 0.4;

  private final SpellSettings.Glacier settings;
  private final Toolbox tools;
  private final Material ice;

  Glacier(SpellSettings.Glacier settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
    this.ice =
        PaperNames.solid(settings.material())
            .orElseThrow(
                () -> new IllegalStateException("glacier material " + settings.material()));
  }

  @Override
  public SpellKind kind() {
    return SpellKind.GLACIER;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var at = Magic.at(caster);
    var facing = Facing.fromYaw(at.getYaw());
    var feet = Aim.pos(at.getBlock());
    var path = new ArrayList<BlockPos>();
    for (var step = 1; step <= settings.length(); step++) {
      path.addAll(slice(feet, facing, step));
    }
    return Aim.buildable(
            tools, caster, Aim.blocks(caster.getWorld(), path), Replaceability.Mode.OPEN_SPACE)
        .map(open -> () -> grind(caster, at, feet, facing));
  }

  private List<BlockPos> slice(BlockPos feet, Facing facing, int step) {
    return Shapes.wall(
        feet.offset(facing.dx() * step, 0, facing.dz() * step),
        facing,
        settings.width(),
        settings.height());
  }

  private void grind(Player caster, Location at, BlockPos feet, Facing facing) {
    var heading = new Vector(facing.dx(), 0, facing.dz());
    var start = new Location(at.getWorld(), feet.x() + 0.5, feet.y(), feet.z() + 0.5).add(heading);
    tools
        .lasting()
        .auras()
        .travelling(
            caster,
            new Auras.Route(start, heading),
            new Auras.Aura(
                kind(),
                Math.max(1, settings.width() / 2.0),
                PULSE,
                PULSE.multipliedBy(settings.length())),
            (owner, centre, index) -> advance(owner, centre, facing, heading));
    tools.fx().sound(kind(), at);
  }

  /** One slice: freeze and shove what stands in it, then raise the ice where it may stand. */
  private void advance(Player caster, Location centre, Facing facing, Vector heading) {
    var ticks = Magic.ticks(settings.freezeSeconds());
    var middle = centre.clone().add(0, settings.height() / 2.0, 0);
    for (var caught :
        tools
            .lasting()
            .auras()
            .inside(caster, middle, settings.width() / 2.0 + 0.5, Targets.Mode.EFFECT)) {
      var blow =
          Harm.Blow.none()
              .withFreeze(caught.getMaxFreezeTicks() + 2 * ticks)
              .withPotion(PotionEffectType.SLOWNESS, ticks, SLOWNESS)
              .withVelocity(heading.clone().multiply(SHOVE).setY(0.1));
      tools.harm().strike(caster, caught, blow);
    }
    var candidates =
        Aim.blocks(
            centre.getWorld(),
            Shapes.wall(Aim.pos(centre.getBlock()), facing, settings.width(), settings.height()));
    var eligible = tools.blocks().eligible(candidates, Replaceability.Mode.OPEN_SPACE);
    var allowed = tools.guard().blocks(caster, ProtectedAction.BUILD, eligible).allowed();
    if (!allowed.isEmpty()) {
      tools
          .blocks()
          .place(allowed, ice.createBlockData(), Duration.ofSeconds(settings.blockSeconds()));
    }
    tools.fx().burst(kind(), middle, 20, settings.width() / 2.0);
  }
}
