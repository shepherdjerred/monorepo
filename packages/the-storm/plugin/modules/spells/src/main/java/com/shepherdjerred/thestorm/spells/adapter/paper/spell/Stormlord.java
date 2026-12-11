package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Cooldowns;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.lasting.Buffs;
import java.time.Duration;
import java.util.List;
import org.bukkit.entity.Player;
import org.bukkit.potion.PotionEffectType;

/**
 * Stormlord (V): for a while the caster becomes the storm. They run fast and fall slowly, rain
 * follows them alone, every melee hit they land calls lightning down on its victim (the caster's
 * own magic blow, so PvP and claims decide it), and Storm Call is ready again at once.
 */
final class Stormlord implements Spell {

  private final SpellSettings.Stormlord settings;
  private final String stormCallGroup;
  private final Toolbox tools;

  Stormlord(SpellSettings.Stormlord settings, String stormCallGroup, Toolbox tools) {
    this.settings = settings;
    this.stormCallGroup = stormCallGroup;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.STORMLORD;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var seconds = settings.durationSeconds();
    var lasts = Duration.ofSeconds(seconds);
    return Result.ok(() -> {
      var id = caster.getUniqueId();
      var now = tools.time().instant();
      Magic.potion(caster, PotionEffectType.SPEED, seconds, settings.speedAmplifier());
      Magic.potion(caster, PotionEffectType.SLOW_FALLING, seconds, 0);
      tools.binds().skies().storm(caster, lasts);
      tools
          .state()
          .buffs()
          .grant(
              new Buffs.Buff(
                  id,
                  id,
                  kind().id(),
                  List.of(new Buffs.Hook.Smite(settings.boltDamage())),
                  now.plus(lasts)));
      Cooldowns.reset(tools.state(), caster, stormCallGroup, now);
      var feet = Magic.at(caster);
      feet.getWorld().strikeLightningEffect(feet);
      tools.fx().cast(kind(), Magic.chest(caster));
      tools.fx().ring(kind(), feet, 3);
    });
  }
}
