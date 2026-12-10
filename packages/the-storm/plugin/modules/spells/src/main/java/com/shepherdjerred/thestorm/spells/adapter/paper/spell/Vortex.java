package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Auras;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.adapter.paper.Targets;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.geometry.Pull;
import com.shepherdjerred.thestorm.spells.domain.geometry.Vec3;
import java.time.Duration;
import java.util.HashSet;
import java.util.Set;
import java.util.UUID;
import org.bukkit.Location;
import org.bukkit.entity.Player;

/**
 * Vortex (IV): a tornado sets off the way the caster faces and travels for a few seconds, flinging
 * skyward (once each) every creature it reaches that the caster may affect, sparing their allies.
 * It moves through anything and changes no block.
 */
final class Vortex implements Spell {

  /** Four steps a second. */
  private static final Duration PULSE = Duration.ofMillis(250);

  /** How tall the funnel is drawn, in blocks. */
  private static final int HEIGHT = 5;

  /** How far ahead of the caster it touches down, in blocks. */
  private static final double AHEAD = 2;

  private final SpellSettings.Tornado settings;
  private final Toolbox tools;

  Vortex(SpellSettings.Tornado settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.VORTEX;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var at = Magic.at(caster);
    var heading = Vec3.facing(at.getYaw(), 0).horizontal().normalized();
    var start = at.clone().add(Magic.vector(heading.times(AHEAD)));
    var step = heading.times(settings.speed() * PULSE.toMillis() / 1000.0);
    return Result.ok(() -> {
      Set<UUID> flung = new HashSet<>();
      tools
          .lasting()
          .auras()
          .travelling(
              caster,
              new Auras.Route(start, Magic.vector(step)),
              new Auras.Aura(
                  kind(), settings.radius(), PULSE, Duration.ofSeconds(settings.durationSeconds())),
              (owner, centre, index) -> whirl(owner, centre, flung));
      tools.fx().sound(kind(), start);
    });
  }

  private void whirl(Player caster, Location centre, Set<UUID> flung) {
    for (var level = 0; level < HEIGHT; level++) {
      var width = 0.4 + level * settings.radius() / HEIGHT;
      tools.fx().ring(kind(), centre.clone().add(0, level, 0), width);
    }
    for (var caught :
        tools.lasting().auras().inside(caster, centre, settings.radius(), Targets.Mode.EFFECT)) {
      if (flung.contains(caught.getUniqueId()) || tools.allies().includes(caster, caught)) {
        continue;
      }
      var spin =
          Pull.swirl(
              Magic.vec(centre),
              Magic.vec(caught.getLocation()),
              new Pull.Spin(settings.lift() / 3, 0, settings.lift()));
      if (tools.harm().strike(caster, caught, Harm.Blow.none().withVelocity(Magic.vector(spin)))) {
        flung.add(caught.getUniqueId());
      }
    }
  }
}
