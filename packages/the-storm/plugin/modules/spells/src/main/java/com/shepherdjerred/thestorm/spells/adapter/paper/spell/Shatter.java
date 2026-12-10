package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.potion.PotionEffectType;

/**
 * Shatter (III): a shard of ice hits the creature in sight, much harder when frost already holds it
 * (frozen by Freeze or powder snow, or slowed by Frostbolt). The blow breaks the frost: the
 * freezing and slowness end.
 */
final class Shatter implements Spell {

  private final SpellSettings.Shatter settings;
  private final Toolbox tools;

  Shatter(SpellSettings.Shatter settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.SHATTER;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    return Aim.creature(tools, caster, settings.range())
        .map(target -> {
          var frozen = frosted(target);
          var damage = frozen ? settings.damage() * settings.frozenMultiplier() : settings.damage();
          var blow = Harm.Blow.none().withDamage(damage).then(Shatter::thaw);
          return () -> {
            if (tools.harm().strike(caster, target, blow)) {
              tools.fx().line(kind(), caster.getEyeLocation(), Magic.chest(target));
              tools.fx().burst(kind(), Magic.chest(target), frozen ? 40 : 16, 0.5);
              tools.fx().sound(kind(), target.getLocation());
            }
          };
        });
  }

  /** True when frost holds {@code target}: frozen, or slowed as ice spells slow. */
  private static boolean frosted(LivingEntity target) {
    return target.getFreezeTicks() > 0 || target.hasPotionEffect(PotionEffectType.SLOWNESS);
  }

  private static void thaw(LivingEntity target) {
    target.setFreezeTicks(0);
    target.removePotionEffect(PotionEffectType.SLOWNESS);
  }
}
