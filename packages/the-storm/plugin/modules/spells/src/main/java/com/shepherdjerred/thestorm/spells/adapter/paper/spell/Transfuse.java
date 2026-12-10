package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import static java.util.Objects.requireNonNull;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.domain.Refusal;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.SpellsCopy;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import org.bukkit.attribute.Attribute;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.event.entity.EntityRegainHealthEvent;

/**
 * Transfusion (II): the caster gives some of their own health to the wounded player in sight. The
 * caster never drops below the health the spell keeps, and gives no more than the other player is
 * missing. Like every effect on another player it needs the caster to be allowed to affect them
 * there (PvP on both claims); nothing is taken unless the health arrives.
 */
final class Transfuse implements Spell {

  private final SpellSettings.Transfuse settings;
  private final Toolbox tools;

  Transfuse(SpellSettings.Transfuse settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.TRANSFUSE;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    return Aim.creatureEffect(tools, caster, settings.range())
        .flatMap(target -> {
          if (!(target instanceof Player)) {
            return Result.err(CastProblem.noTarget(SpellsCopy.targetPlayerInSight()));
          }
          if (missing(target) <= 0) {
            return Result.err(CastProblem.noTarget(SpellsCopy.targetWoundedPlayerInSight()));
          }
          if (gift(caster, target) <= 0) {
            return Result.err(CastProblem.refused(new Refusal.TooWeak()));
          }
          return Result.ok(() -> {
            var given = gift(caster, target);
            if (given <= 0) {
              return;
            }
            var transfusion =
                Harm.Blow.none()
                    .then(healed -> healed.heal(given, EntityRegainHealthEvent.RegainReason.MAGIC));
            if (tools.harm().strike(caster, target, transfusion)) {
              caster.setHealth(caster.getHealth() - given);
              tools.fx().line(kind(), Magic.chest(caster), Magic.chest(target));
              tools.fx().cast(kind(), Magic.chest(target));
            }
          });
        });
  }

  /** How much the caster can give {@code target} now. */
  private double gift(Player caster, LivingEntity target) {
    var spare = caster.getHealth() - settings.keep();
    return Math.max(0, Math.min(settings.amount(), Math.min(spare, missing(target))));
  }

  private static double missing(LivingEntity target) {
    var max = requireNonNull(target.getAttribute(Attribute.MAX_HEALTH), "living max health");
    return max.getValue() - target.getHealth();
  }
}
