package com.shepherdjerred.thestorm.spells.domain.lasting;

import com.shepherdjerred.thestorm.spells.domain.lasting.Buffs.Buff;
import com.shepherdjerred.thestorm.spells.domain.lasting.Buffs.Hit;
import com.shepherdjerred.thestorm.spells.domain.lasting.Buffs.Hook;
import com.shepherdjerred.thestorm.spells.domain.lasting.Buffs.Reaction;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;

/**
 * The buff hooks that move a hit somewhere else: Soul Link passes a share of the damage its holder
 * takes to the linked creature, Overcharge spends itself on the holder's next melee hit to arc to
 * more enemies, and Repel turns projectiles away. Pure; {@link Buffs#resolve} folds the outcome
 * into its {@link Buffs.Resolution}.
 *
 * <p>A hit dealt by a reaction never shares or arcs again, so two linked creatures cannot pass the
 * same damage back and forth and an arc never sets off another arc.
 */
final class Rebounds {

  /**
   * What the rebounding hooks make of a hit.
   *
   * @param damage what the victim still takes
   * @param reactions arcs and redirected shares to run once the hit lands
   * @param consumed one-shot buffs the hit used up
   */
  record Outcome(double damage, List<Reaction> reactions, List<Buff> consumed) {}

  private Rebounds() {}

  /**
   * The outcome of {@code hit}, already worth {@code damage} after the victim's other buffs, under
   * the victim's and attacker's buffs.
   */
  static Outcome of(Hit hit, double damage, List<Buff> victimBuffs, List<Buff> attackerBuffs) {
    var reactions = new ArrayList<Reaction>();
    var consumed = new ArrayList<Buff>();
    if (hit.reaction()) {
      return new Outcome(damage, reactions, consumed);
    }
    var kept = damage;
    var share = strongestShare(victimBuffs);
    if (share.isPresent() && damage > 0) {
      var link = share.get();
      var passed = damage * link.hook().fraction();
      kept = damage - passed;
      reactions.add(new Reaction.Redirect(link.buff().caster(), link.hook().linked(), passed));
    }
    if (hit.melee() && hit.attacker().isPresent()) {
      for (var buff : attackerBuffs) {
        for (var hook : buff.hooks()) {
          if (hook instanceof Hook.Overcharge(var arcs, var arcDamage, var jumpRange)) {
            reactions.add(
                new Reaction.Arc(buff.caster(), hit.victim(), arcs, arcDamage, jumpRange));
            consumed.add(buff);
          }
        }
      }
    }
    return new Outcome(kept, reactions, consumed);
  }

  /** True when {@code buffs} turn projectiles away. */
  static boolean deflects(List<Buff> buffs) {
    return buffs.stream()
        .flatMap(buff -> buff.hooks().stream())
        .anyMatch(Hook.Deflect.class::isInstance);
  }

  private record Link(Buff buff, Hook.Share hook) {}

  private static Optional<Link> strongestShare(List<Buff> buffs) {
    Optional<Link> best = Optional.empty();
    for (var buff : buffs) {
      for (var hook : buff.hooks()) {
        if (hook instanceof Hook.Share share
            && (best.isEmpty() || share.fraction() > best.get().hook().fraction())) {
          best = Optional.of(new Link(buff, share));
        }
      }
    }
    return best;
  }
}
