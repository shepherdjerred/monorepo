package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.spells.adapter.paper.AttributeTimers;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.lasting.Buffs;
import java.time.Duration;
import java.util.List;
import org.bukkit.attribute.Attribute;
import org.bukkit.attribute.AttributeModifier;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Player;
import org.bukkit.util.Vector;

/**
 * Freezing a creature in time (Stasis, Time Stop). A mob is {@link
 * com.shepherdjerred.thestorm.spells.adapter.paper.MobControl#freeze frozen}: no AI, no gravity, no
 * damage either way, restored even after a crash. A player is locked instead: transient modifiers
 * take their movement, jumping and mining away (stripped on expiry, quit, death, shutdown and
 * join), and a buff makes them immune and harmless until it ends. Callers apply this through {@link
 * com.shepherdjerred.thestorm.spells.adapter.paper.Harm#strike}, so the guard and PvP decide it.
 */
final class Stills {

  /** Multiplying by {@code 1 + LOCKED}: nothing left. */
  private static final double LOCKED = -1;

  private static final List<Attribute> LOCKS =
      List.of(Attribute.MOVEMENT_SPEED, Attribute.JUMP_STRENGTH, Attribute.BLOCK_BREAK_SPEED);

  /**
   * One spell's freeze.
   *
   * @param kind the spell; a player's lock and buff are keyed by it
   * @param lasts how long the freeze holds
   */
  record Freeze(SpellKind kind, Duration lasts) {}

  private Stills() {}

  /**
   * Freezes {@code target} as {@code caster}'s {@code freeze}; false when it cannot be frozen (a
   * boss, a scripted NPC, a creature that is neither a mob nor a player).
   */
  static boolean freeze(Toolbox tools, Player caster, LivingEntity target, Freeze freeze) {
    return switch (target) {
      case Mob mob -> tools.mobs().freeze(caster, mob, freeze.lasts());
      case Player player -> {
        lock(tools, caster, player, freeze);
        yield true;
      }
      default -> false;
    };
  }

  private static void lock(Toolbox tools, Player caster, Player player, Freeze freeze) {
    var kind = freeze.kind();
    var lasts = freeze.lasts();
    for (var attribute : LOCKS) {
      tools
          .lasting()
          .modifiers()
          .apply(
              player,
              kind,
              new AttributeTimers.Change(
                  attribute, LOCKED, AttributeModifier.Operation.MULTIPLY_SCALAR_1),
              lasts);
    }
    player.setVelocity(new Vector());
    tools
        .state()
        .buffs()
        .grant(
            new Buffs.Buff(
                player.getUniqueId(),
                caster.getUniqueId(),
                kind.id(),
                List.of(new Buffs.Hook.Immune(), new Buffs.Hook.Harmless()),
                tools.time().instant().plus(lasts)));
  }
}
