package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Auras;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.adapter.paper.Targets;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import java.time.Duration;
import org.bukkit.Location;
import org.bukkit.entity.Enemy;
import org.bukkit.entity.Player;

/**
 * Tempest (V): a storm cell follows the caster. Rain falls on them alone (the world's weather never
 * changes), and every few seconds lightning hits a random hostile monster within reach that they
 * may harm, rain or not. The bolt is a visual effect; its damage is the spell's own, so it never
 * sets blocks alight.
 */
final class Tempest implements Spell {

  /** How high above the caster the storm cell's clouds show. */
  private static final double CLOUD_HEIGHT = 6;

  private final SpellSettings.Tempest settings;
  private final Toolbox tools;

  Tempest(SpellSettings.Tempest settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.TEMPEST;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var lasts = Duration.ofSeconds(settings.durationSeconds());
    return Result.ok(() -> {
      tools.binds().skies().storm(caster, lasts);
      tools
          .lasting()
          .auras()
          .following(
              caster,
              new Auras.Aura(
                  kind(), settings.radius(), Duration.ofSeconds(settings.everySeconds()), lasts),
              (owner, at, index) -> strike(owner, at));
      tools.fx().cast(kind(), Magic.chest(caster));
      tools.fx().ring(kind(), Magic.at(caster), settings.radius());
    });
  }

  private void strike(Player caster, Location centre) {
    var cloud = centre.clone().add(0, CLOUD_HEIGHT, 0);
    tools.fx().burst(kind(), cloud, 40, 2.5);
    var hostiles =
        tools
            .lasting()
            .auras()
            .inside(caster, centre, settings.radius(), Targets.Mode.DAMAGE)
            .stream()
            .filter(Enemy.class::isInstance)
            .toList();
    if (hostiles.isEmpty()) {
      return;
    }
    var target = hostiles.get(tools.random().nextInt(hostiles.size()));
    if (tools.harm().strike(caster, target, Harm.Blow.none().withDamage(settings.damage()))) {
      var at = target.getLocation();
      at.getWorld().strikeLightningEffect(at);
      tools.fx().line(kind(), cloud, Magic.chest(target));
      tools.fx().sound(kind(), at);
    }
  }
}
