package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Auras;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.adapter.paper.Targets;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.SpellsCopy;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.geometry.Pull;
import com.shepherdjerred.thestorm.spells.domain.geometry.Shapes;
import java.time.Duration;
import java.util.Comparator;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.entity.Player;

/**
 * Whirlpool (III): water near where the caster looks starts to spin. For a few seconds it drags
 * every swimmer the caster may affect around and in toward its centre, and pulls them under.
 */
final class Whirlpool implements Spell {

  /** Five pulses a second, so the drag is smooth. */
  private static final Duration PULSE = Duration.ofMillis(200);

  private final SpellSettings.Vortex settings;
  private final Toolbox tools;

  Whirlpool(SpellSettings.Vortex settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.WHIRLPOOL;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    return Sights.point(tools, caster, settings.range())
        .flatMap(point -> water(point, settings.radius()))
        .map(centre ->
            () -> {
              tools
                  .lasting()
                  .auras()
                  .fixed(
                      caster,
                      centre,
                      new Auras.Aura(
                          kind(),
                          settings.radius(),
                          PULSE,
                          Duration.ofSeconds(settings.durationSeconds())),
                      this::churn);
              tools.fx().sound(kind(), centre);
            });
  }

  /** The water nearest {@code point}, within {@code reach} (also Maelstrom's). */
  static Result<Location, CastProblem> water(Location point, double reach) {
    var world = point.getWorld();
    var radius = (int) Math.floor(reach);
    return Aim.blocks(world, Shapes.ball(Aim.pos(point.getBlock()), radius)).stream()
        .filter(block -> block.getType() == Material.WATER)
        .min(Comparator.comparingDouble(block -> block.getLocation().distanceSquared(point)))
        .map(block -> block.getLocation().add(0.5, 0.5, 0.5))
        .<Result<Location, CastProblem>>map(Result::ok)
        .orElseGet(() -> Result.err(CastProblem.noTarget(SpellsCopy.targetWaterNearby())));
  }

  private void churn(Player caster, Location centre, int index) {
    var strength = settings.strength();
    tools.fx().ring(kind(), centre, 1 + index % 3);
    for (var swimmer :
        tools.lasting().auras().inside(caster, centre, settings.radius(), Targets.Mode.EFFECT)) {
      if (!swimmer.isInWater()) {
        continue;
      }
      var spin =
          Pull.swirl(
              Magic.vec(centre),
              Magic.vec(swimmer.getLocation()),
              new Pull.Spin(strength, strength, -strength / 2));
      tools.harm().strike(caster, swimmer, Harm.Blow.none().withVelocity(Magic.vector(spin)));
    }
  }
}
