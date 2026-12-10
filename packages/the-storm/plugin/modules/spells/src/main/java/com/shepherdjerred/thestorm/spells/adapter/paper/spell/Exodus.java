package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Teleports;
import com.shepherdjerred.thestorm.spells.adapter.paper.Waypoints;
import com.shepherdjerred.thestorm.spells.domain.Refusal;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import java.util.ArrayList;
import java.util.List;
import org.bukkit.Location;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.event.player.PlayerTeleportEvent;

/**
 * Exodus (V): the caster and every ally near them (town members and their own pets) go to the
 * caster's Mark, each to the nearest safe spot there. Each teleport is checked on its own: an ally
 * player goes only where they themselves may enter, a pet only where the caster may. A Mark in a
 * world closed to magic is refused, when the spell is prepared and again just before the caster
 * leaves; the caster's own teleport decides the cast, and allies follow once it has gone.
 */
final class Exodus implements Spell {

  /** One traveller and where they land. */
  private record Passage(LivingEntity traveller, Location destination) {}

  private final SpellSettings.Exodus settings;
  private final Toolbox tools;

  Exodus(SpellSettings.Exodus settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.EXODUS;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var mark =
        tools
            .waypoints()
            .of(caster.getUniqueId())
            .flatMap(waypoint -> Waypoints.locate(tools.server(), waypoint));
    if (mark.isEmpty()) {
      return Result.err(CastProblem.refused(new Refusal.NoMark()));
    }
    var wanted = mark.get();
    if (tools.sealed().isSealed(wanted)) {
      return Result.err(CastProblem.refused(new Refusal.SealedDestination()));
    }
    if (!tools.teleports().loadArea(wanted, settings.searchRadius())) {
      return Result.err(CastProblem.refused(new Refusal.DestinationLoading()));
    }
    return tools
        .teleports()
        .arrival(caster, wanted, settings.searchRadius())
        .map(destination -> exodus(caster, destination, allies(caster, wanted)));
  }

  /** Every ally but the caster with the spot they may land on; allies with none stay behind. */
  private List<Passage> allies(Player caster, Location wanted) {
    var passages = new ArrayList<Passage>();
    for (var ally : tools.allies().around(caster, settings.radius())) {
      if (ally.equals(caster)) {
        continue;
      }
      var entrant = ally instanceof Player player ? player : caster;
      if (tools.teleports().arrival(entrant, wanted, settings.searchRadius())
          instanceof Result.Ok<Location, CastProblem>(var destination)) {
        passages.add(new Passage(ally, destination));
      }
    }
    return passages;
  }

  private Effect exodus(Player caster, Location destination, List<Passage> allies) {
    var from = Magic.at(caster);
    return new Effect() {
      @Override
      public void beforeCommit(Runnable commit, Runnable failed) {
        if (tools.sealed().isSealed(destination)) {
          tools.say().refusal(caster, new Refusal.SealedDestination());
          failed.run();
          return;
        }
        if (Teleports.teleport(caster, destination)) {
          commit.run();
        } else {
          failed.run();
        }
      }

      @Override
      public void apply() {
        tools.fx().cast(kind(), from);
        tools.fx().ring(kind(), from, settings.radius());
        for (var passage : allies) {
          var traveller = passage.traveller();
          var leaving = traveller.getLocation();
          if (traveller.isValid()
              && !traveller.isDead()
              && carry(traveller, passage.destination())) {
            tools.fx().burst(kind(), leaving.add(0, 1, 0), 20, 0.4);
          }
        }
        tools.fx().cast(kind(), destination);
      }
    };
  }

  private static boolean carry(LivingEntity traveller, Location destination) {
    if (traveller instanceof Player player) {
      return Teleports.teleport(player, destination);
    }
    return traveller.teleport(destination, PlayerTeleportEvent.TeleportCause.PLUGIN);
  }
}
