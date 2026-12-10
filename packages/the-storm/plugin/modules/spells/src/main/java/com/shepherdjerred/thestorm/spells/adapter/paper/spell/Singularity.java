package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Auras;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.adapter.paper.Strikes;
import com.shepherdjerred.thestorm.spells.adapter.paper.Targets;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.geometry.Knockback;
import com.shepherdjerred.thestorm.spells.domain.geometry.Pull;
import com.shepherdjerred.thestorm.spells.domain.geometry.Rings;
import com.shepherdjerred.thestorm.spells.domain.lasting.Volleys;
import java.time.Duration;
import org.bukkit.Location;
import org.bukkit.Particle;
import org.bukkit.entity.Player;

/**
 * Singularity (V): a black hole opens where the caster looks. For a few seconds it drags every
 * creature within reach toward its centre, crushing harder the closer they are, then implodes in a
 * shockwave that hurts and throws everything out. Damage and particles only: it breaks no block.
 */
final class Singularity implements Spell {

  /** Five pulls a second, so the drag is smooth. */
  private static final Duration PULSE = Duration.ofMillis(200);

  /** Pulses between crushes: one a second. */
  private static final int CRUSH_EVERY = 5;

  private static final double SHOCK_LIFT = 0.5;

  private final SpellSettings.Singularity settings;
  private final Toolbox tools;

  Singularity(SpellSettings.Singularity settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.SINGULARITY;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var lasts = Duration.ofSeconds(settings.durationSeconds());
    return Sights.point(tools, caster, settings.range())
        .map(point -> point.clone().add(0, 1, 0))
        .map(centre ->
            () -> {
              tools
                  .lasting()
                  .auras()
                  .fixed(
                      caster,
                      centre,
                      new Auras.Aura(kind(), settings.radius(), PULSE, lasts),
                      this::drag);
              tools
                  .lasting()
                  .strikes()
                  .launch(
                      caster,
                      new Strikes.Target(kind(), centre, settings.radius()),
                      new Volleys.Plan(lasts, 1, Duration.ZERO),
                      (owner, at, wave) -> implode(owner, at));
              tools.fx().sound(kind(), centre);
            });
  }

  private void drag(Player caster, Location centre, int index) {
    var radius = settings.radius();
    var core = Magic.vec(centre);
    centre.getWorld().spawnParticle(Particle.SQUID_INK, centre, 30, 0.4, 0.4, 0.4, 0.01);
    tools.fx().ring(kind(), centre, radius * (1 - (index % CRUSH_EVERY) / (double) CRUSH_EVERY));
    var crushing = index % CRUSH_EVERY == CRUSH_EVERY - 1;
    for (var victim : tools.lasting().auras().inside(caster, centre, radius, Targets.Mode.DAMAGE)) {
      var at = Magic.vec(victim.getLocation());
      var blow =
          Harm.Blow.none().withVelocity(Magic.vector(Pull.toward(core, at, settings.pull())));
      var crush = Rings.falloff(at.distance(core), radius, settings.crush(), 0);
      tools.harm().strike(caster, victim, crushing && crush > 0 ? blow.withDamage(crush) : blow);
    }
  }

  private void implode(Player caster, Location centre) {
    var radius = settings.radius();
    var core = Magic.vec(centre);
    centre.getWorld().spawnParticle(Particle.EXPLOSION_EMITTER, centre, 1);
    centre
        .getWorld()
        .spawnParticle(Particle.SQUID_INK, centre, 200, radius / 3, 1, radius / 3, 0.2);
    tools.fx().burst(kind(), centre, 150, radius / 2);
    for (var step = 1; step <= 3; step++) {
      tools.fx().ring(kind(), centre, radius * step / 3);
    }
    tools.fx().sound(kind(), centre);
    for (var victim : tools.lasting().auras().inside(caster, centre, radius, Targets.Mode.DAMAGE)) {
      var at = Magic.vec(victim.getLocation());
      var shove = Knockback.away(core, at, settings.shockwave(), SHOCK_LIFT);
      var blow = Harm.Blow.none().withVelocity(Magic.vector(shove));
      var damage =
          Rings.falloff(
              at.distance(core), radius, settings.implosion(), Math.min(1, settings.implosion()));
      tools.harm().strike(caster, victim, damage > 0 ? blow.withDamage(damage) : blow);
    }
  }
}
