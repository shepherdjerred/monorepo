package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.adapter.paper.Strikes;
import com.shepherdjerred.thestorm.spells.adapter.paper.Targets;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.geometry.Rings;
import com.shepherdjerred.thestorm.spells.domain.lasting.Volleys;
import java.time.Duration;
import org.bukkit.Location;
import org.bukkit.Particle;
import org.bukkit.entity.Player;

/**
 * Meteor (IV): a warning ring appears where the caster looks; a moment later a meteor slams down
 * there, hurting every creature within reach the caster may harm (most at the centre) and setting
 * it alight. Damage and particles only: no explosion, no fire block, no broken block.
 */
final class Meteor implements Spell {

  /** How high above the target the meteor starts its fall. */
  private static final double SKY_HEIGHT = 30;

  /** The least an impact deals inside its radius, so the rim still stings. */
  private static final double RIM_DAMAGE = 1;

  private final SpellSettings.Meteor settings;
  private final Toolbox tools;

  Meteor(SpellSettings.Meteor settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.METEOR;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    return Sights.point(tools, caster, settings.range())
        .map(point ->
            () -> {
              tools
                  .lasting()
                  .strikes()
                  .launch(
                      caster,
                      new Strikes.Target(kind(), point, settings.radius()),
                      new Volleys.Plan(
                          Duration.ofSeconds(settings.telegraphSeconds()), 1, Duration.ZERO),
                      (owner, at, wave) -> slam(owner, at));
              tools.fx().sound(kind(), point);
            });
  }

  private void slam(Player caster, Location at) {
    var radius = settings.radius();
    var world = at.getWorld();
    tools.fx().beam(kind(), at.clone().add(0, SKY_HEIGHT, 0), at);
    world.spawnParticle(Particle.EXPLOSION_EMITTER, at, 1);
    world.spawnParticle(Particle.FLAME, at, 120, radius / 2, 0.5, radius / 2, 0.15);
    world.spawnParticle(Particle.LARGE_SMOKE, at, 60, radius / 2, 1, radius / 2, 0.05);
    tools.fx().burst(kind(), at, 80, radius / 2);
    tools.fx().ring(kind(), at, radius);
    tools.fx().sound(kind(), at);
    var centre = Magic.vec(at);
    for (var victim : tools.lasting().auras().inside(caster, at, radius, Targets.Mode.DAMAGE)) {
      var damage =
          Rings.falloff(
              Magic.vec(victim.getLocation()).distance(centre),
              radius,
              settings.damage(),
              Math.min(RIM_DAMAGE, settings.damage()));
      tools
          .harm()
          .strike(
              caster,
              victim,
              Harm.Blow.none().withDamage(damage).withFire(Magic.ticks(settings.fireSeconds())));
    }
  }
}
