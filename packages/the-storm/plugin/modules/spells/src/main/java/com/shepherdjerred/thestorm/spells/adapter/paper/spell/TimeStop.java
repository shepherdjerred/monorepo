package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.SpellsCopy;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import java.time.Duration;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Player;
import org.bukkit.entity.Projectile;

/**
 * Time Stop (V): time halts around the caster for a few seconds. Every hostile monster they can see
 * nearby that they may affect is frozen (no movement, attacks or damage), and every arrow, fireball
 * or other vanilla projectile in the air nearby hangs still, then flies on exactly as it was. The
 * caster and their allies move freely.
 */
final class TimeStop implements Spell {

  /** The time-stop sphere's rings, as heights above the caster's feet. */
  private static final double[] SPHERE_HEIGHTS = {0.2, 1, 2, 3};

  /** The most projectiles one cast holds, so a volley of thousands stays cheap. */
  private static final int MAX_PROJECTILES = 64;

  private final SpellSettings.Sway settings;
  private final Toolbox tools;

  TimeStop(SpellSettings.Sway settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.TIMESTOP;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var radius = settings.radius();
    var screened =
        tools
            .guard()
            .creatures(
                caster,
                tools.targets().hostilesInView(caster, radius).stream()
                    .filter(mob -> tools.mobs().controllable(mob))
                    .toList());
    var feet = Magic.at(caster);
    var projectiles =
        feet.getWorld().getNearbyEntitiesByType(Projectile.class, feet, radius).stream()
            .filter(projectile -> projectile.getLocation().distanceSquared(feet) <= radius * radius)
            .filter(projectile -> tools.binds().projectiles().canHold(caster, projectile))
            .limit(MAX_PROJECTILES)
            .toList();
    if (screened.allowed().isEmpty() && projectiles.isEmpty()) {
      return Result.err(CastProblem.nothingAllowed(screened, SpellsCopy.targetMonsterNearby()));
    }
    var lasts = Duration.ofSeconds(settings.durationSeconds());
    var mobs = screened.allowed();
    return Result.ok(() -> {
      for (var mob : mobs) {
        freeze(caster, mob, lasts);
      }
      for (var projectile : projectiles) {
        if (tools.binds().projectiles().hold(caster, projectile, lasts)) {
          tools.fx().burst(kind(), projectile.getLocation(), 6, 0.2);
        }
      }
      for (var height : SPHERE_HEIGHTS) {
        tools.fx().ring(kind(), feet.clone().add(0, height, 0), radius);
      }
      tools.fx().cast(kind(), Magic.chest(caster));
    });
  }

  private void freeze(Player caster, Mob mob, Duration lasts) {
    var frozen =
        Harm.Blow.none()
            .then(held -> Stills.freeze(tools, caster, held, new Stills.Freeze(kind(), lasts)));
    if (tools.harm().strike(caster, mob, frozen)) {
      tools.fx().burst(kind(), Magic.chest(mob), 16, 0.4);
    }
  }
}
