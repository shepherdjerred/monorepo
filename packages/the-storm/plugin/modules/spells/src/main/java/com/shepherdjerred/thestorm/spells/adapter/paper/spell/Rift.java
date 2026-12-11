package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.protection.ProtectedAction;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Auras;
import com.shepherdjerred.thestorm.spells.adapter.paper.Teleports;
import com.shepherdjerred.thestorm.spells.adapter.paper.Waypoints;
import com.shepherdjerred.thestorm.spells.domain.Refusal;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import java.time.Duration;
import java.util.HashSet;
import java.util.Set;
import java.util.UUID;
import org.bukkit.Location;
import org.bukkit.entity.Player;
import org.bukkit.event.player.PlayerTeleportEvent;

/**
 * Rift (IV): a shimmering two-way rift opens between where the caster stands and their Mark for a
 * while. The caster and their allies (town members and their own pets) who step into either end
 * come out at the other; a player crosses only into land they may enter. Someone who just crossed
 * must step out of the rift before crossing back. Refused without a Mark, with a Mark in another
 * world, and (like every spell) in a sealed world or toward a sealed Mark; it closes when its
 * caster leaves, dies or is silenced.
 */
final class Rift implements Spell {

  /** Four checks of each end a second. */
  private static final Duration PULSE = Duration.ofMillis(250);

  private final SpellSettings.Rift settings;
  private final Toolbox tools;

  Rift(SpellSettings.Rift settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.RIFT;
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
    if (tools.sealed().isSealed(mark.get())) {
      return Result.err(CastProblem.refused(new Refusal.SealedDestination()));
    }
    var near = Magic.at(caster);
    if (!mark.get().getWorld().equals(near.getWorld())) {
      return Result.err(CastProblem.refused(new Refusal.MarkElsewhere()));
    }
    if (!tools.teleports().loadArea(mark.get(), settings.searchRadius())) {
      return Result.err(CastProblem.refused(new Refusal.DestinationLoading()));
    }
    return tools
        .teleports()
        .arrival(caster, near, settings.searchRadius())
        .flatMap(here ->
            tools
                .teleports()
                .arrival(caster, mark.get(), settings.searchRadius())
                .map(far -> () -> open(caster, here, far)));
  }

  private void open(Player caster, Location near, Location far) {
    var crossed = new HashSet<UUID>();
    tools
        .lasting()
        .auras()
        .fixed(
            caster,
            near,
            new Auras.Aura(
                kind(), settings.radius(), PULSE, Duration.ofSeconds(settings.durationSeconds())),
            (owner, at, index) -> {
              tools.fx().ring(kind(), near, settings.radius());
              tools.fx().ring(kind(), far, settings.radius());
              crossed.removeIf(id -> !inside(id, near) && !inside(id, far));
              cross(owner, near, far, crossed);
              cross(owner, far, near, crossed);
            });
    tools.fx().cast(kind(), near);
    tools.fx().cast(kind(), far);
  }

  /** Moves the caster and allies standing in the {@code from} end to {@code to}. */
  private void cross(Player caster, Location from, Location to, Set<UUID> crossed) {
    for (var traveller :
        from.getWorld()
            .getNearbyLivingEntities(
                from,
                settings.radius(),
                creature -> creature.getLocation().distance(from) <= settings.radius())) {
      if (crossed.contains(traveller.getUniqueId())
          || !tools.allies().includes(caster, traveller)) {
        continue;
      }
      var who = traveller instanceof Player player ? player : caster;
      if (!(tools
              .teleports()
              .arrival(
                  who,
                  to,
                  settings.searchRadius(),
                  spot -> tools.guard().denial(who, ProtectedAction.TELEPORT_INTO, spot).isEmpty())
          instanceof Result.Ok(var landing))) {
        continue;
      }
      crossed.add(traveller.getUniqueId());
      var moved =
          traveller instanceof Player player
              ? Teleports.teleport(player, landing)
              : traveller.teleport(landing, PlayerTeleportEvent.TeleportCause.PLUGIN);
      if (moved) {
        tools.fx().burst(kind(), landing.clone().add(0, 1, 0), 16, 0.4);
        tools.fx().sound(kind(), landing);
      }
    }
  }

  private boolean inside(UUID id, Location end) {
    var entity = tools.server().getEntity(id);
    return entity != null
        && entity.getWorld().equals(end.getWorld())
        && entity.getLocation().distance(end) <= settings.radius() + 1;
  }
}
