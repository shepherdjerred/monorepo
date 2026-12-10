package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.adapter.paper.SpellProjectiles;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import java.util.Optional;
import org.bukkit.entity.Player;
import org.bukkit.entity.SmallFireball;

/**
 * Ember (II): a bolt of fire that hurts and burns what it hits. It never ignites a block: its
 * vanilla hit is replaced by the spell's blow.
 */
final class Ember implements Spell {

  private final SpellSettings.Ember settings;
  private final Toolbox tools;

  Ember(SpellSettings.Ember settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.EMBER;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var blow =
        Harm.Blow.none()
            .withDamage(settings.damage())
            .withFire(Magic.ticks(settings.fireSeconds()));
    return Bolts.thrown(
        tools,
        caster,
        new SpellProjectiles.Shot(
            kind(),
            SmallFireball.class,
            Optional.empty(),
            settings.speed(),
            Bolts.LIFETIME,
            (target, heading) -> blow,
            SpellProjectiles.Wake.none()));
  }
}
