package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.SpellProjectiles;
import java.time.Duration;
import org.bukkit.entity.Player;

/**
 * Spells that throw a projectile (Pebble, Ember, Frostbolt). The throw itself needs no target or
 * protection check; the hit does, when it lands ({@link SpellProjectiles}).
 */
final class Bolts {

  /** How long a spell projectile flies before it vanishes. */
  static final Duration LIFETIME = Duration.ofSeconds(4);

  private Bolts() {}

  /** An effect that throws {@code shot} from the caster's eyes. */
  static Result<Effect, CastProblem> thrown(
      Toolbox tools, Player caster, SpellProjectiles.Shot shot) {
    return Result.ok(() -> {
      tools.harm().breakStealth(caster);
      tools.projectiles().launch(caster, shot);
      tools.fx().sound(shot.kind(), caster.getEyeLocation());
    });
  }
}
