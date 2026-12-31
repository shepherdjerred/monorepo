package com.shepherdjerred.thestorm.spells.adapter.paper;

import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.lasting.Buffs;
import java.util.List;
import org.bukkit.entity.LivingEntity;

/**
 * Lands what accruing buffs owe when they run out (Death Mark): each burst is a blow from the
 * buff's caster through {@link Harm}, checked by the guard and PvP as it lands. The buff is already
 * gone, so the burst adds to no tally and can never set off another. A caster who has left, or a
 * holder no longer loaded, owes and takes nothing. Main thread only.
 */
final class Bursts {

  private final Lasting.Parts parts;

  Bursts(Lasting.Parts parts) {
    this.parts = parts;
  }

  /** Lands the bursts {@code expired} buffs owe. */
  void land(List<Buffs.Buff> expired) {
    for (var burst : Buffs.bursts(expired)) {
      var caster = parts.server().getPlayer(burst.caster());
      if (caster == null
          || !(parts.server().getEntity(burst.target()) instanceof LivingEntity target)
          || !parts.targets().affectable(caster, target)
          || parts.sealed().isSealed(target.getWorld())) {
        continue;
      }
      var blow = Harm.Blow.none().withDamage(burst.damage());
      if (parts.harm().of(burst.spell()).strike(caster, target, blow)) {
        SpellKind.byId(burst.spell())
            .ifPresent(kind -> {
              var chest = target.getLocation().add(0, target.getHeight() / 2, 0);
              parts.fx().burst(kind, chest, 60, 0.6);
              parts.fx().sound(kind, chest);
            });
      }
    }
  }
}
