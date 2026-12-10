package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.SpellsCopy;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import java.util.List;
import org.bukkit.attribute.Attribute;
import org.bukkit.entity.Player;
import org.bukkit.event.entity.EntityRegainHealthEvent;
import org.bukkit.potion.PotionEffectType;

/**
 * Cauterize (III): the caster burns out poison, wither and hunger and closes their wounds, at the
 * price of catching fire for a moment. Refused when there is nothing to burn out or heal.
 */
final class Cauterize implements Spell {

  private static final List<PotionEffectType> BURNED_OUT =
      List.of(PotionEffectType.POISON, PotionEffectType.WITHER, PotionEffectType.HUNGER);

  private final SpellSettings.Cauterize settings;
  private final Toolbox tools;

  Cauterize(SpellSettings.Cauterize settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.CAUTERIZE;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var afflictions = BURNED_OUT.stream().filter(caster::hasPotionEffect).toList();
    var maxHealth = caster.getAttribute(Attribute.MAX_HEALTH);
    var wounded = maxHealth != null && caster.getHealth() < maxHealth.getValue();
    if (afflictions.isEmpty() && !wounded) {
      return Result.err(CastProblem.noTarget(SpellsCopy.targetAffliction()));
    }
    return Result.ok(() -> {
      afflictions.forEach(caster::removePotionEffect);
      caster.heal(settings.heal(), EntityRegainHealthEvent.RegainReason.MAGIC);
      caster.setFireTicks(Math.max(caster.getFireTicks(), Magic.ticks(settings.fireSeconds())));
      tools.fx().cast(kind(), Magic.chest(caster));
    });
  }
}
