package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.lasting.Climb;
import java.time.Duration;
import org.bukkit.entity.Player;

/**
 * Wallcrawl (II): for a while the caster climbs any wall they walk into, like a spider, and clings
 * to it while sneaking. Climbing never hurts on the way down from the top.
 */
final class Wallcrawl implements Spell {

  private final SpellSettings.Timed settings;
  private final Toolbox tools;

  Wallcrawl(SpellSettings.Timed settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.WALLCRAWL;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    return Result.ok(() -> {
      tools
          .lasting()
          .strides()
          .start(caster, kind(), Duration.ofSeconds(settings.durationSeconds()), Wallcrawl::climb);
      tools.fx().cast(kind(), Magic.chest(caster));
    });
  }

  /** One tick on the wall: up while walking into it, still while sneaking. */
  private static void climb(Player crawler) {
    var at = Magic.at(crawler);
    var world = crawler.getWorld();
    var againstWall =
        Climb.feelers(Magic.vec(at), at.getYaw()).stream()
            .anyMatch(point ->
                world
                    .getBlockAt(
                        (int) Math.floor(point.x()),
                        (int) Math.floor(point.y()),
                        (int) Math.floor(point.z()))
                    .isSolid());
    var velocity = crawler.getVelocity();
    Climb.upward(againstWall, crawler.isSneaking(), velocity.getY())
        .ifPresent(upward -> {
          crawler.setVelocity(velocity.setY(upward));
          crawler.setFallDistance(0);
        });
  }
}
