package com.shepherdjerred.thestorm.sndbots.adapter.paper;

import com.shepherdjerred.thestorm.snd.app.CombatModifiers;
import com.shepherdjerred.thestorm.sndbots.adapter.content.SndBotsConfig;
import java.util.Set;
import java.util.UUID;

/**
 * The stat buffs of one match's cheating bots, scoped to their bodies: more damage dealt and less
 * taken through the module's {@link CombatModifiers} (bonding's, times the buffs), a faster pace
 * and a bow that reaches full draw sooner. Bodies are Citizens NPCs with no client connection, so
 * no packet anticheat sees them. Main thread only.
 */
public final class CheatRuntime implements CombatModifiers {

  private final BondRuntime bonds;
  private final SndBotsConfig.StatBuffs buffs;
  private final Roster roster;
  private Set<UUID> buffed = Set.of();

  public CheatRuntime(BondRuntime bonds, SndBotsConfig.StatBuffs buffs, Roster roster) {
    this.bonds = bonds;
    this.buffs = buffs;
    this.roster = roster;
  }

  /** The match's buffed bot bodies: they move faster and draw their bows sooner at once. */
  public void beginMatch(Set<UUID> bodies) {
    endMatch();
    buffed = Set.copyOf(bodies);
    for (var uuid : buffed) {
      roster.bodies().pace(uuid, buffs.pace());
      roster.bot(uuid).ifPresent(bot -> bot.fullDrawTicks(buffs.bowFullDrawTicks()));
    }
  }

  /** Every buffed body plays fair again. */
  public void endMatch() {
    for (var uuid : buffed) {
      roster.bodies().pace(uuid, 1);
      roster.bot(uuid).ifPresent(bot -> bot.fullDrawTicks(BodyDriver.FULL_DRAW_TICKS));
    }
    buffed = Set.of();
  }

  /** Whether the body {@code uuid} plays with the stat buffs this match. */
  public boolean buffed(UUID uuid) {
    return buffed.contains(uuid);
  }

  // ---- snd.app.CombatModifiers -----------------------------------------------------------------

  @Override
  public double incomingDamageMultiplier(UUID victim) {
    return bonds.incomingDamageMultiplier(victim)
        * (buffed(victim) ? buffs.damageTakenMultiplier() : 1);
  }

  @Override
  public double outgoingDamageMultiplier(UUID attacker) {
    return buffed(attacker) ? buffs.damageDealtMultiplier() : 1;
  }

  @Override
  public int bonusFuseSeconds(UUID combatant, String bombId) {
    return bonds.bonusFuseSeconds(combatant, bombId);
  }
}
