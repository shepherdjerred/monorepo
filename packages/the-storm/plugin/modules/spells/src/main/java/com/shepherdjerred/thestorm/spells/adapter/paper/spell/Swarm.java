package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Summons;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import java.time.Duration;
import org.bukkit.entity.Bee;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;

/**
 * Swarm (III): bees burst from the caster and attack the creature in sight for a while, then
 * vanish. They are summons ({@link Summons}): no hive, no drops, no honey, never saved, and their
 * stings are checked as the caster's own attack, so claims and PvP rules hold. They leave when the
 * target dies or gets away.
 */
final class Swarm implements Spell {

  /** How long a bee stays angry between steps. */
  private static final int ANGER_TICKS = 40;

  private final SpellSettings.Swarm settings;
  private final Toolbox tools;

  Swarm(SpellSettings.Swarm settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.SWARM;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    return Aim.creatureEffect(tools, caster, settings.range()).map(target -> swarm(caster, target));
  }

  private Effect swarm(Player caster, LivingEntity target) {
    var spec =
        new Summons.Spec<>(
            kind(),
            Bee.class,
            Duration.ofSeconds(settings.durationSeconds()),
            settings.bees(),
            Summons.Hurt.FIGHTS,
            0,
            bee -> {},
            (owner, summon) -> sting(owner, summon, target));
    return new Effect() {
      @Override
      public void beforeCommit(Runnable commit, Runnable failed) {
        var summoned = 0;
        for (var index = 0; index < settings.bees(); index++) {
          var at = caster.getEyeLocation().add(0.4 * (index - 1), 0.3, 0.4 * (index % 2));
          if (tools.summons().summon(caster, at, spec).isPresent()) {
            summoned++;
          }
        }
        (summoned > 0 ? commit : failed).run();
      }

      @Override
      public void apply() {
        tools.harm().breakStealth(caster);
        tools.fx().line(kind(), caster.getEyeLocation(), Magic.chest(target));
        tools.fx().sound(kind(), caster.getEyeLocation());
      }
    };
  }

  /** Keeps a bee on its target while the caster may still attack it; dismisses it otherwise. */
  private void sting(Player caster, Entity summon, LivingEntity target) {
    if (!(summon instanceof Bee bee)) {
      return;
    }
    if (!target.isValid()
        || !target.getWorld().equals(bee.getWorld())
        || !tools.summons().mayAttack(caster, target)) {
      tools.summons().dismiss(bee.getUniqueId());
      return;
    }
    bee.setHasStung(false);
    bee.setAnger(ANGER_TICKS);
    bee.setTarget(target);
  }
}
