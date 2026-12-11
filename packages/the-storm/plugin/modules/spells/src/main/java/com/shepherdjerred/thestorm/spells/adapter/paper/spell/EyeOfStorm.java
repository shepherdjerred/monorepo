package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Auras;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.adapter.paper.Targets;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.geometry.Knockback;
import java.time.Duration;
import java.util.HashSet;
import java.util.UUID;
import org.bukkit.Location;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
import org.bukkit.potion.PotionEffectType;

/**
 * Eye of the Storm (V): a storm wall rises around where the caster stands. For a while, the caster
 * and their allies inside it regenerate and resist damage in its calm eye, while gales hurt every
 * other creature inside the caster may harm and throw it outward past the wall.
 */
final class EyeOfStorm implements Spell {

  private static final Duration PULSE = Duration.ofSeconds(1);

  /** How long each pulse's blessing lasts: past the next pulse, so it never flickers. */
  private static final int BLESSING_SECONDS = 2;

  private static final double LIFT = 0.35;

  /** The storm wall's rings, as fractions of the radius, and how high each layer shows. */
  private static final double[] WALL_HEIGHTS = {0.2, 1.5, 3};

  private final SpellSettings.Eye settings;
  private final Toolbox tools;

  EyeOfStorm(SpellSettings.Eye settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.EYEOFSTORM;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var centre = Magic.at(caster);
    return Result.ok(() -> {
      tools
          .lasting()
          .auras()
          .fixed(
              caster,
              centre,
              new Auras.Aura(
                  kind(), settings.radius(), PULSE, Duration.ofSeconds(settings.durationSeconds())),
              (owner, at, index) -> blow(owner, at));
      tools.fx().cast(kind(), centre);
    });
  }

  private void blow(Player caster, Location centre) {
    var radius = settings.radius();
    for (var height : WALL_HEIGHTS) {
      tools.fx().ring(kind(), centre.clone().add(0, height, 0), radius);
    }
    tools.fx().sound(kind(), centre);
    var allies = new HashSet<UUID>();
    Entity body = caster;
    var reach = radius + body.getLocation().distance(centre);
    for (var ally : tools.allies().around(caster, reach)) {
      if (ally.getLocation().distance(centre) > radius) {
        continue;
      }
      allies.add(ally.getUniqueId());
      Magic.potion(ally, PotionEffectType.REGENERATION, BLESSING_SECONDS, settings.amplifier());
      Magic.potion(ally, PotionEffectType.RESISTANCE, BLESSING_SECONDS, settings.amplifier());
    }
    for (var enemy : tools.lasting().auras().inside(caster, centre, radius, Targets.Mode.DAMAGE)) {
      if (allies.contains(enemy.getUniqueId())) {
        continue;
      }
      var gale =
          Knockback.away(Magic.vec(centre), Magic.vec(enemy.getLocation()), settings.push(), LIFT);
      var blow = Harm.Blow.none().withVelocity(Magic.vector(gale));
      tools
          .harm()
          .strike(caster, enemy, settings.damage() > 0 ? blow.withDamage(settings.damage()) : blow);
    }
  }
}
