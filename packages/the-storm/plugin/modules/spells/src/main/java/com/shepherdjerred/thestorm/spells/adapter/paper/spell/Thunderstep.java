package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.adapter.paper.Teleports;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.geometry.Knockback;
import java.util.List;
import java.util.Optional;
import org.bukkit.Location;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;

/**
 * Thunderstep (III): the caster blinks to where they look (a safe spot with a clear line, in land
 * they may teleport into) with a thunderclap at both ends that hurts and throws back every creature
 * around each that the caster may harm.
 */
final class Thunderstep implements Spell {

  private static final int SEARCH_RADIUS = 2;
  private static final double LIFT = 0.3;

  private final SpellSettings.Thunderstep settings;
  private final Toolbox tools;

  Thunderstep(SpellSettings.Thunderstep settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.THUNDERSTEP;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var eyes = caster.getEyeLocation();
    var from = Magic.at(caster);
    return tools
        .teleports()
        .arrival(caster, aim(caster), SEARCH_RADIUS, spot -> Teleports.clearPath(eyes, spot))
        .map(destination -> {
          var leaving = around(caster, from);
          var arriving = around(caster, destination);
          return new Effect() {
            @Override
            public void beforeCommit(Runnable commit, Runnable failed) {
              if (Teleports.teleport(caster, destination)) {
                commit.run();
              } else {
                failed.run();
              }
            }

            @Override
            public void apply() {
              clap(caster, from, leaving);
              clap(caster, destination, arriving);
            }
          };
        });
  }

  /** The creatures around {@code centre} the caster may harm. */
  private List<LivingEntity> around(Player caster, Location centre) {
    return tools
        .guard()
        .creatures(caster, tools.targets().around(caster, centre, settings.radius()))
        .allowed();
  }

  private void clap(Player caster, Location centre, List<LivingEntity> victims) {
    var origin = Magic.vec(centre);
    for (var victim : victims) {
      var push =
          Knockback.away(origin, Magic.vec(victim.getLocation()), settings.knockback(), LIFT);
      tools
          .harm()
          .strike(
              caster,
              victim,
              Harm.Blow.none().withDamage(settings.damage()).withVelocity(Magic.vector(push)));
    }
    tools.fx().cast(kind(), centre);
    tools.fx().ring(kind(), centre, settings.radius());
  }

  /** Where the caster aims to land: before the block in sight, or at the end of the range. */
  private Location aim(Player caster) {
    var eye = caster.getEyeLocation();
    var facing = Magic.at(caster);
    var landing =
        tools
            .targets()
            .blockInSight(caster, settings.range())
            .flatMap(hit ->
                hit.getHitBlock() == null || hit.getHitBlockFace() == null
                    ? Optional.<Location>empty()
                    : Optional.of(
                        hit.getHitBlock().getRelative(hit.getHitBlockFace()).getLocation()))
            .orElseGet(() -> eye.clone().add(eye.getDirection().multiply(settings.range())));
    landing.setRotation(facing.getYaw(), facing.getPitch());
    return landing;
  }
}
