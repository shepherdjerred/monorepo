package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.adapter.paper.Strikes;
import com.shepherdjerred.thestorm.spells.adapter.paper.Targets;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.geometry.Knockback;
import com.shepherdjerred.thestorm.spells.domain.geometry.Rings;
import com.shepherdjerred.thestorm.spells.domain.lasting.Volleys;
import java.time.Duration;
import org.bukkit.Location;
import org.bukkit.entity.Player;

/**
 * Seismic Wave (IV): the caster stamps, and rings of shockwave roll outward from where they stood,
 * one after another. Each ring hurts the creatures it crosses that the caster may harm and throws
 * them up and away. It breaks no block.
 */
final class Seismic implements Spell {

  private static final Duration TELEGRAPH = Duration.ofMillis(500);
  private static final Duration BETWEEN_WAVES = Duration.ofMillis(600);

  private final SpellSettings.Seismic settings;
  private final Toolbox tools;

  Seismic(SpellSettings.Seismic settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.SEISMIC;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var centre = Magic.at(caster);
    return Result.ok(() -> {
      tools
          .lasting()
          .strikes()
          .launch(
              caster,
              new Strikes.Target(kind(), centre, settings.radius()),
              new Volleys.Plan(TELEGRAPH, settings.waves(), BETWEEN_WAVES),
              this::quake);
      tools.fx().cast(kind(), centre);
    });
  }

  private void quake(Player caster, Location centre, int wave) {
    var band = Rings.wave(wave, settings.waves(), settings.radius());
    tools.fx().ring(kind(), centre, band.outer());
    tools.fx().ring(kind(), centre.clone().add(0, 0.5, 0), (band.inner() + band.outer()) / 2);
    tools.fx().sound(kind(), centre);
    var core = Magic.vec(centre);
    for (var victim :
        tools.lasting().auras().inside(caster, centre, band.outer(), Targets.Mode.DAMAGE)) {
      var at = Magic.vec(victim.getLocation());
      if (!band.contains(core, at)) {
        continue;
      }
      var throwOut = Knockback.away(core, at, settings.push(), settings.lift());
      var blow = Harm.Blow.none().withVelocity(Magic.vector(throwOut));
      tools
          .harm()
          .strike(
              caster, victim, settings.damage() > 0 ? blow.withDamage(settings.damage()) : blow);
      tools.fx().burst(kind(), victim.getLocation(), 10, 0.4);
    }
  }
}
