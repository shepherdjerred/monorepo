package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.adapter.paper.Strikes;
import com.shepherdjerred.thestorm.spells.adapter.paper.Targets;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.lasting.Volleys;
import java.time.Duration;
import org.bukkit.Location;
import org.bukkit.entity.Player;
import org.bukkit.potion.PotionEffectType;

/**
 * Hailstorm (III): a ring marks where the caster looks; a second later hail starts to fall there, a
 * wave each second, hurting and slowing every creature underneath the caster may harm.
 */
final class Hailstorm implements Spell {

  private static final Duration TELEGRAPH = Duration.ofSeconds(1);
  private static final Duration BETWEEN_WAVES = Duration.ofSeconds(1);

  /** How high above the target the hail shows. */
  private static final double CLOUD_HEIGHT = 4;

  private final SpellSettings.Hail settings;
  private final Toolbox tools;

  Hailstorm(SpellSettings.Hail settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.HAILSTORM;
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
                      new Volleys.Plan(TELEGRAPH, settings.waves(), BETWEEN_WAVES),
                      (owner, at, wave) -> hail(owner, at));
              tools.fx().sound(kind(), point);
            });
  }

  private void hail(Player caster, Location at) {
    var blow =
        Harm.Blow.none()
            .withDamage(settings.damage())
            .withPotion(PotionEffectType.SLOWNESS, Magic.ticks(settings.slownessSeconds()), 1);
    tools
        .fx()
        .burst(
            kind(),
            at.clone().add(0, CLOUD_HEIGHT, 0),
            (int) Math.ceil(settings.radius() * 20),
            settings.radius() / 2);
    tools.fx().sound(kind(), at);
    for (var victim :
        tools.lasting().auras().inside(caster, at, settings.radius(), Targets.Mode.DAMAGE)) {
      tools.harm().strike(caster, victim, blow);
    }
  }
}
