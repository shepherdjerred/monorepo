package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Auras;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.adapter.paper.Targets;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.geometry.Pull;
import java.time.Duration;
import org.bukkit.Location;
import org.bukkit.Particle;
import org.bukkit.entity.Player;

/**
 * Maelstrom (V): a huge whirlpool opens in the water near where the caster looks. For a few seconds
 * it drags every swimmer the caster may affect around, in and under, and each second batters it and
 * drains its air.
 */
final class Maelstrom implements Spell {

  /** Five pulses a second, so the drag is smooth. */
  private static final Duration PULSE = Duration.ofMillis(200);

  /** Pulses between batterings: one a second. */
  private static final int BATTER_EVERY = 5;

  /** How far from the aimed point the whirlpool looks for water. */
  private static final double WATER_SEARCH = 6;

  /** The spiral arms drawn each pulse. */
  private static final int ARMS = 4;

  private final SpellSettings.Maelstrom settings;
  private final Toolbox tools;

  Maelstrom(SpellSettings.Maelstrom settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.MAELSTROM;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    return Sights.point(tools, caster, settings.range())
        .flatMap(point -> Whirlpool.water(point, WATER_SEARCH))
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
              tools.fx().cast(kind(), centre);
            });
  }

  private void churn(Player caster, Location centre, int index) {
    var radius = settings.radius();
    spiral(centre, index);
    var battering = index % BATTER_EVERY == 0;
    if (battering) {
      tools.fx().sound(kind(), centre);
    }
    var strength = settings.strength();
    var spin = new Pull.Spin(strength, strength, -strength / 2);
    for (var swimmer :
        tools.lasting().auras().inside(caster, centre, radius, Targets.Mode.EFFECT)) {
      if (!swimmer.isInWater()) {
        continue;
      }
      var drag =
          Harm.Blow.none()
              .withVelocity(
                  Magic.vector(
                      Pull.swirl(Magic.vec(centre), Magic.vec(swimmer.getLocation()), spin)));
      if (battering) {
        drag =
            drag.withDamage(settings.damage())
                .then(victim ->
                    victim.setRemainingAir(
                        Math.max(0, victim.getRemainingAir() - settings.airTicks())));
      }
      tools.harm().strike(caster, swimmer, drag);
    }
  }

  /** Spiral arms turning a little each pulse, from the rim down into the eye. */
  private void spiral(Location centre, int index) {
    var radius = settings.radius();
    var world = centre.getWorld();
    var steps = (int) Math.ceil(radius * 2);
    for (var arm = 0; arm < ARMS; arm++) {
      for (var step = 0; step < steps; step++) {
        var reach = radius * (1 - step / (double) steps);
        var angle = 2 * Math.PI * arm / ARMS + index * 0.35 + step * 0.4;
        var point =
            centre
                .clone()
                .add(Math.cos(angle) * reach, -step / (double) steps, Math.sin(angle) * reach);
        world.spawnParticle(Particle.BUBBLE_POP, point, 1, 0, 0, 0, 0);
      }
    }
    tools.fx().ring(kind(), centre, radius);
  }
}
