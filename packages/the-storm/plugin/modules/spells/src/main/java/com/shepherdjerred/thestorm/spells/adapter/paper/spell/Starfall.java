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
import org.bukkit.entity.Enemy;
import org.bukkit.entity.Player;

/**
 * Starfall (V): a ring marks the area where the caster looks; then stars fall into it one after
 * another, each streaking down from high above onto a random hostile monster there that the caster
 * may harm, visible from far away. A star with no monster to hit lands harmlessly in the area.
 */
final class Starfall implements Spell {

  private static final Duration TELEGRAPH = Duration.ofSeconds(1);
  private static final Duration BETWEEN_STARS = Duration.ofMillis(300);

  /** How high above its target a star starts its fall. */
  private static final double SKY_HEIGHT = 40;

  private final SpellSettings.Starfall settings;
  private final Toolbox tools;

  Starfall(SpellSettings.Starfall settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.STARFALL;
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
                      new Volleys.Plan(TELEGRAPH, settings.stars(), BETWEEN_STARS),
                      (owner, at, wave) -> fall(owner, at));
              tools.fx().sound(kind(), point);
            });
  }

  private void fall(Player caster, Location area) {
    var radius = settings.radius();
    var hostiles =
        tools.lasting().auras().inside(caster, area, radius, Targets.Mode.DAMAGE).stream()
            .filter(Enemy.class::isInstance)
            .toList();
    var random = tools.random();
    if (hostiles.isEmpty()) {
      var angle = random.nextDouble(2 * Math.PI);
      var distance = random.nextDouble(radius);
      var spot = area.clone().add(Math.cos(angle) * distance, 0, Math.sin(angle) * distance);
      streak(spot);
      return;
    }
    var target = hostiles.get(random.nextInt(hostiles.size()));
    streak(target.getLocation());
    tools.harm().strike(caster, target, Harm.Blow.none().withDamage(settings.damage()));
  }

  private void streak(Location landing) {
    tools.fx().beam(kind(), landing.clone().add(0, SKY_HEIGHT, 0), landing);
    tools.fx().burst(kind(), landing, 40, 0.8);
    tools.fx().sound(kind(), landing);
  }
}
