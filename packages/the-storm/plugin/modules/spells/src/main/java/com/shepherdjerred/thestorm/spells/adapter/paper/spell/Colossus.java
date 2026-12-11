package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.AttributeTimers;
import com.shepherdjerred.thestorm.spells.adapter.paper.Teleports;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.SpellsCopy;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import java.time.Duration;
import java.util.List;
import org.bukkit.attribute.Attribute;
import org.bukkit.attribute.AttributeModifier;
import org.bukkit.entity.Player;
import org.bukkit.util.BoundingBox;

/**
 * Colossus (V): the caster grows to a giant for a while: bigger, reaching further and hitting
 * harder, but slower on their feet. Every change is a timed, transient modifier, gone when it ends,
 * when they leave or die, and at shutdown. It is refused under a roof too low to grow under.
 */
final class Colossus implements Spell {

  /** A standing player's height, in blocks, before scaling. */
  private static final double BODY_HEIGHT = 1.8;

  private static final double HALF_BODY_WIDTH = 0.3;

  private final SpellSettings.Colossus settings;
  private final Toolbox tools;

  Colossus(SpellSettings.Colossus settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.COLOSSUS;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    if (!roomToGrow(caster)) {
      return Result.err(CastProblem.noTarget(SpellsCopy.targetOpenSpace()));
    }
    var lasts = Duration.ofSeconds(settings.durationSeconds());
    var changes =
        List.of(
            new AttributeTimers.Change(
                Attribute.SCALE,
                settings.scale() - 1,
                AttributeModifier.Operation.MULTIPLY_SCALAR_1),
            new AttributeTimers.Change(
                Attribute.ENTITY_INTERACTION_RANGE,
                settings.reach(),
                AttributeModifier.Operation.ADD_NUMBER),
            new AttributeTimers.Change(
                Attribute.BLOCK_INTERACTION_RANGE,
                settings.reach(),
                AttributeModifier.Operation.ADD_NUMBER),
            new AttributeTimers.Change(
                Attribute.ATTACK_DAMAGE, settings.damage(), AttributeModifier.Operation.ADD_NUMBER),
            new AttributeTimers.Change(
                Attribute.MOVEMENT_SPEED,
                -settings.slowdown(),
                AttributeModifier.Operation.MULTIPLY_SCALAR_1));
    return Result.ok(() -> {
      for (var change : changes) {
        tools.lasting().modifiers().apply(caster, kind(), change, lasts);
      }
      var feet = Magic.at(caster);
      tools.fx().cast(kind(), feet);
      tools.fx().burst(kind(), Magic.chest(caster), 60, 1.2);
      tools.fx().ring(kind(), feet, 2.5);
    });
  }

  /** True when nothing solid stands where the grown caster's body would be. */
  private boolean roomToGrow(Player caster) {
    var feet = Magic.at(caster);
    var scale = settings.scale();
    var reach = HALF_BODY_WIDTH * scale;
    var body =
        new BoundingBox(
            feet.getX() - reach,
            feet.getY(),
            feet.getZ() - reach,
            feet.getX() + reach,
            feet.getY() + BODY_HEIGHT * scale,
            feet.getZ() + reach);
    return Teleports.clearBody(feet.getWorld(), body);
  }
}
