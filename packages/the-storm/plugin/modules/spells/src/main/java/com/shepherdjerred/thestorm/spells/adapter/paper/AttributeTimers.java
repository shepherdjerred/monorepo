package com.shepherdjerred.thestorm.spells.adapter.paper;

import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.lasting.HeldModifiers;
import java.time.Duration;
import java.time.Instant;
import java.util.UUID;
import org.bukkit.NamespacedKey;
import org.bukkit.Registry;
import org.bukkit.attribute.Attribute;
import org.bukkit.attribute.AttributeModifier;
import org.bukkit.entity.LivingEntity;

/**
 * Attribute modifiers that last a while (Pixie's scale; later Barkskin's armour and Colossus's
 * size). Each is keyed {@code thestorm:spell_<id>}, so casting again replaces it rather than
 * stacking. Modifiers are transient (the server never saves them with the creature), are removed
 * when they expire and when their holder leaves, dies or enters a sealed world, and all of them at
 * shutdown; {@link #stripStale} removes any a crash left on a joining player. Main thread only.
 */
public final class AttributeTimers {

  private final HeldModifiers held = new HeldModifiers();
  private final Lasting.Parts parts;

  AttributeTimers(Lasting.Parts parts) {
    this.parts = parts;
  }

  /**
   * One attribute change.
   *
   * @param attribute what changes, for example {@link Attribute#SCALE}
   * @param amount by how much
   * @param operation how {@code amount} applies
   */
  public record Change(Attribute attribute, double amount, AttributeModifier.Operation operation) {}

  /**
   * Gives {@code holder} {@code kind}'s {@code change} for {@code lasts}, replacing the one an
   * earlier cast gave.
   *
   * @throws IllegalStateException when the creature has no such attribute (a spell's bug)
   */
  public void apply(LivingEntity holder, SpellKind kind, Change change, Duration lasts) {
    var attribute = change.attribute();
    var instance = holder.getAttribute(attribute);
    if (instance == null) {
      throw new IllegalStateException(holder.getType() + " has no attribute " + attribute.key());
    }
    var key = key(kind);
    instance.removeModifier(key);
    instance.addTransientModifier(new AttributeModifier(key, change.amount(), change.operation()));
    held.hold(
        new HeldModifiers.Held(holder.getUniqueId(), attribute.key().asString(), key.getKey()),
        lasts,
        parts.time().instant());
  }

  /** True while {@code holder} carries {@code kind}'s modifier on {@code attribute}. */
  public boolean holds(LivingEntity holder, Attribute attribute, SpellKind kind) {
    return held.holds(
        new HeldModifiers.Held(
            holder.getUniqueId(), attribute.key().asString(), key(kind).getKey()),
        parts.time().instant());
  }

  boolean active(UUID player) {
    return held.holders().contains(player);
  }

  /** Removes the modifiers that ran out and those held in sealed worlds. */
  void tick(Instant now) {
    held.expire(now).forEach(this::remove);
    for (var holder : held.holders()) {
      var entity = parts.server().getEntity(holder);
      if (entity != null && parts.excluded(entity)) {
        held.release(holder, now).forEach(this::remove);
      }
    }
  }

  /** Removes every modifier on {@code holder}: they left or died. */
  void endFor(LivingEntity holder) {
    held.release(holder.getUniqueId(), parts.time().instant())
        .forEach(modifier -> remove(holder, modifier));
  }

  /** Removes every modifier from every creature still in the world, at shutdown. */
  void endAll() {
    held.releaseAll(parts.time().instant()).forEach(this::remove);
  }

  /** Removes every spell modifier from {@code creature}, whatever left it there. */
  static void stripStale(LivingEntity creature) {
    for (var attribute : Registry.ATTRIBUTE) {
      var instance = creature.getAttribute(attribute);
      if (instance == null) {
        continue;
      }
      for (var modifier : instance.getModifiers()) {
        var key = modifier.getKey();
        if (HeldModifiers.isSpellKey(key.getNamespace(), key.getKey())) {
          instance.removeModifier(key);
        }
      }
    }
  }

  private void remove(HeldModifiers.Held modifier) {
    if (parts.server().getEntity(modifier.holder()) instanceof LivingEntity holder) {
      remove(holder, modifier);
    }
  }

  private static void remove(LivingEntity holder, HeldModifiers.Held modifier) {
    var attributeKey = NamespacedKey.fromString(modifier.attribute());
    var attribute = attributeKey == null ? null : Registry.ATTRIBUTE.get(attributeKey);
    var instance = attribute == null ? null : holder.getAttribute(attribute);
    if (instance != null) {
      instance.removeModifier(new NamespacedKey(HeldModifiers.NAMESPACE, modifier.key()));
    }
  }

  private static NamespacedKey key(SpellKind kind) {
    return new NamespacedKey(HeldModifiers.NAMESPACE, HeldModifiers.keyFor(kind.id()));
  }
}
