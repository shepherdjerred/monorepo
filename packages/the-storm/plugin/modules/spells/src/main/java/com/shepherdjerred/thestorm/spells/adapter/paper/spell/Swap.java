package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.protection.ProtectedAction;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Teleports;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import org.bukkit.Location;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.event.player.PlayerTeleportEvent;

/**
 * Swap (II): the caster and the creature in sight trade places. Moving a creature is harm, so the
 * caster must be allowed to harm it (for a player, PvP on both claims); the caster's landing is a
 * safe spot in land they may teleport into, and a player target must be allowed into the caster's
 * spot too. Both moves happen before the cast pays: if either is refused, neither stays.
 */
final class Swap implements Spell {

  private static final int SEARCH_RADIUS = 1;

  private final SpellSettings.Range settings;
  private final Toolbox tools;

  Swap(SpellSettings.Range settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.SWAP;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    return Aim.creatureEffect(tools, caster, settings.range())
        .flatMap(target -> {
          var from = Magic.at(caster);
          var there = target.getLocation();
          var wanted =
              new Location(
                  there.getWorld(), there.getX(), there.getY(), there.getZ(), from.getYaw(), 0);
          var into = new Location(from.getWorld(), from.getX(), from.getY(), from.getZ());
          into.setYaw(there.getYaw());
          if (target instanceof Player victim) {
            var denial = tools.guard().denial(victim, ProtectedAction.TELEPORT_INTO, into);
            if (denial.isPresent()) {
              return Result.err(new CastProblem.Protected(denial.get()));
            }
          }
          return tools
              .teleports()
              .arrival(caster, wanted, SEARCH_RADIUS)
              .map(destination -> swap(caster, target, into, destination));
        });
  }

  private Effect swap(Player caster, LivingEntity target, Location into, Location destination) {
    var from = Magic.at(caster);
    var there = target.getLocation();
    return new Effect() {
      @Override
      public void beforeCommit(Runnable commit, Runnable failed) {
        if (!target.isValid()
            || target.isDead()
            || tools.harm().denial(caster, target).isPresent()
            || !target.teleport(into, PlayerTeleportEvent.TeleportCause.PLUGIN)) {
          failed.run();
          return;
        }
        if (!Teleports.teleport(caster, destination)) {
          target.teleport(there, PlayerTeleportEvent.TeleportCause.PLUGIN);
          failed.run();
          return;
        }
        target.setFallDistance(0);
        tools.harm().breakStealth(caster);
        commit.run();
      }

      @Override
      public void apply() {
        tools.fx().cast(kind(), from);
        tools.fx().cast(kind(), destination);
      }
    };
  }
}
