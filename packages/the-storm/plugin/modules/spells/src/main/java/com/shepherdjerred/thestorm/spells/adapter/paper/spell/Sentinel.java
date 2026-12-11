package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.protection.ProtectedAction;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.adapter.paper.Summons;
import com.shepherdjerred.thestorm.spells.adapter.paper.Targets;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.SpellsCopy;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import java.time.Duration;
import org.bukkit.FluidCollisionMode;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.block.Block;
import org.bukkit.entity.BlockDisplay;
import org.bukkit.entity.Enemy;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.util.Transformation;
import org.joml.AxisAngle4f;
import org.joml.Vector3f;

/**
 * Sentinel (III): an amethyst turret rises on the block in sight, in open space on land the caster
 * may build on. Every second for a while it fires an arcane dart at the nearest hostile monster it
 * can see in reach that the caster may harm. The turret is a summon ({@link Summons}): a display
 * with no block behind it, never saved, gone when its time is up or its caster leaves.
 */
final class Sentinel implements Spell {

  /** Steps between darts: the summons step four times a second. */
  private static final int STEPS_PER_DART = 4;

  /** The turret's size, as a share of a block. */
  private static final float SIZE = 0.6f;

  private final SpellSettings.Turret settings;
  private final Toolbox tools;

  Sentinel(SpellSettings.Turret settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.SENTINEL;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var hit = tools.targets().blockInSight(caster, settings.range());
    if (hit.isEmpty()) {
      return Result.err(CastProblem.noTarget(SpellsCopy.targetBlockInSight()));
    }
    var face = hit.get().getHitBlockFace();
    var against = hit.get().getHitBlock();
    if (face == null || against == null) {
      return Result.err(CastProblem.noTarget(SpellsCopy.targetBlockInSight()));
    }
    var spot = against.getRelative(face);
    if (!spot.isPassable() || spot.isLiquid()) {
      return Result.err(CastProblem.noTarget(SpellsCopy.targetOpenSpace()));
    }
    var denial = tools.guard().denial(caster, ProtectedAction.BUILD, spot.getLocation());
    if (denial.isPresent()) {
      return Result.err(new CastProblem.Protected(denial.get()));
    }
    return Result.ok(raise(caster, spot));
  }

  private Effect raise(Player caster, Block spot) {
    var steps = new int[1];
    var spec =
        new Summons.Spec<>(
            kind(),
            BlockDisplay.class,
            Duration.ofSeconds(settings.durationSeconds()),
            1,
            Summons.Hurt.IGNORES,
            0,
            Sentinel::shape,
            (owner, turret) -> {
              if (steps[0]++ % STEPS_PER_DART == 0) {
                fire(owner, turret);
              }
            });
    return new Effect() {
      @Override
      public void beforeCommit(Runnable commit, Runnable failed) {
        (tools.summons().summon(caster, spot.getLocation(), spec).isPresent() ? commit : failed)
            .run();
      }

      @Override
      public void apply() {
        tools.fx().cast(kind(), spot.getLocation().add(0.5, 0.5, 0.5));
      }
    };
  }

  private static void shape(BlockDisplay turret) {
    turret.setBlock(Material.AMETHYST_BLOCK.createBlockData());
    var inset = (1 - SIZE) / 2;
    turret.setTransformation(
        new Transformation(
            new Vector3f(inset, 0, inset),
            new AxisAngle4f(),
            new Vector3f(SIZE, SIZE, SIZE),
            new AxisAngle4f()));
  }

  /** One dart from {@code turret} to the nearest hostile monster it can see. */
  private void fire(Player caster, Entity turret) {
    var eye = turret.getLocation().add(0.5, SIZE, 0.5);
    tools.lasting().auras().inside(caster, eye, settings.reach(), Targets.Mode.DAMAGE).stream()
        .filter(Enemy.class::isInstance)
        .filter(target -> sees(eye, target))
        .findFirst()
        .ifPresent(target -> {
          if (tools.harm().strike(caster, target, Harm.Blow.none().withDamage(settings.damage()))) {
            tools.fx().line(kind(), eye, Magic.chest(target));
            tools.fx().sound(kind(), eye);
          }
        });
  }

  /** True when nothing solid stands between {@code eye} and {@code target}'s body. */
  private static boolean sees(Location eye, LivingEntity target) {
    var body = Magic.chest(target);
    var delta = body.toVector().subtract(eye.toVector());
    var distance = delta.length();
    return distance < 1.0e-3
        || eye.getWorld()
                .rayTraceBlocks(eye, delta.normalize(), distance, FluidCollisionMode.NEVER, true)
            == null;
  }
}
