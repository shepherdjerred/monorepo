package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.domain.Refusal;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.geometry.Pull;
import org.bukkit.Location;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.event.player.PlayerTeleportEvent;

/**
 * Displace (III): the creature in sight vanishes and reappears at a random safe spot some way off.
 * Moving it counts as harming it, so the caster must be allowed to, and the landing must be a safe
 * spot in land the caster may teleport into. NPCs and the immune bosses never move.
 */
final class Displace implements Spell {

  /** How many random landings to try before giving up. */
  private static final int TRIES = 16;

  /** How far from each random landing to look for a safe spot. */
  private static final int SEARCH_RADIUS = 3;

  private final SpellSettings.Displace settings;
  private final Toolbox tools;

  Displace(SpellSettings.Displace settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.DISPLACE;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    return Aim.creatureEffect(tools, caster, settings.range())
        .flatMap(target -> landing(caster, target).map(spot -> displace(caster, target, spot)));
  }

  /** The first random landing that is safe and open to the caster, or why there is none. */
  private Result<Location, CastProblem> landing(Player caster, LivingEntity target) {
    var at = target.getLocation();
    Result<Location, CastProblem> last = Result.err(CastProblem.refused(new Refusal.NoSafeSpot()));
    for (var point :
        Pull.scatter(
            Magic.vec(at),
            new Pull.Ring(settings.minDistance(), settings.maxDistance()),
            TRIES,
            tools.random())) {
      var wanted = new Location(at.getWorld(), point.x(), point.y(), point.z(), at.getYaw(), 0);
      var spot = tools.teleports().arrival(caster, wanted, SEARCH_RADIUS);
      if (spot instanceof Result.Ok<Location, CastProblem>) {
        return spot;
      }
      last = spot;
    }
    return last;
  }

  private Effect displace(Player caster, LivingEntity target, Location spot) {
    var from = target.getLocation();
    return new Effect() {
      @Override
      public void beforeCommit(Runnable commit, Runnable failed) {
        if (tools.harm().denial(caster, target).isPresent()
            || !target.teleport(spot, PlayerTeleportEvent.TeleportCause.PLUGIN)) {
          failed.run();
          return;
        }
        target.setFallDistance(0);
        tools.harm().breakStealth(caster);
        commit.run();
      }

      @Override
      public void apply() {
        tools.fx().line(kind(), caster.getEyeLocation(), from.clone().add(0, 1, 0));
        tools.fx().cast(kind(), from);
        tools.fx().cast(kind(), spot);
      }
    };
  }
}
