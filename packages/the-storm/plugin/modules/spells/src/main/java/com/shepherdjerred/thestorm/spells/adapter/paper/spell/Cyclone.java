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
import org.bukkit.entity.Player;

/**
 * Cyclone (III): a small whirlwind spins where the caster looks for a few seconds, lifting and
 * spinning every creature caught in it that the caster may affect. It lifts nobody higher than its
 * own top.
 */
final class Cyclone implements Spell {

  /** Five pulses a second, so the spin is smooth. */
  private static final Duration PULSE = Duration.ofMillis(200);

  /** How tall the whirlwind is, in blocks above where it touches down. */
  private static final double HEIGHT = 4;

  private final SpellSettings.Vortex settings;
  private final Toolbox tools;

  Cyclone(SpellSettings.Vortex settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.CYCLONE;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    return Sights.point(tools, caster, settings.range())
        .map(point ->
            () -> {
              tools
                  .lasting()
                  .auras()
                  .fixed(
                      caster,
                      point,
                      new Auras.Aura(
                          kind(),
                          settings.radius(),
                          PULSE,
                          Duration.ofSeconds(settings.durationSeconds())),
                      this::spin);
              tools.fx().sound(kind(), point);
            });
  }

  private void spin(Player caster, Location centre, int index) {
    var strength = settings.strength();
    for (var level = 0; level < HEIGHT; level++) {
      tools.fx().ring(kind(), centre.clone().add(0, level, 0), 0.5 + level * 0.3);
    }
    for (var caught :
        tools.lasting().auras().inside(caster, centre, settings.radius(), Targets.Mode.EFFECT)) {
      var at = caught.getLocation();
      var lift = at.getY() < centre.getY() + HEIGHT ? strength : 0;
      var spin =
          Pull.swirl(Magic.vec(centre), Magic.vec(at), new Pull.Spin(strength, strength / 2, lift));
      tools.harm().strike(caster, caught, Harm.Blow.none().withVelocity(Magic.vector(spin)));
    }
  }
}
