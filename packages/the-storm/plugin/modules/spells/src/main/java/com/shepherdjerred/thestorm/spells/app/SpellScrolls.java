package com.shepherdjerred.thestorm.spells.app;

import java.util.Optional;
import java.util.OptionalInt;
import java.util.Set;
import org.bukkit.inventory.ItemStack;

/**
 * Spell items for other modules: single-use casting scrolls and discovery books that teach spells.
 * Main thread only.
 */
public interface SpellScrolls {

  /**
   * The permission that teaches a discovery spell, for example {@code
   * thestorm.spells.learned.blink}.
   */
  static String learnedPermission(String spellId) {
    return "thestorm.spells.learned." + spellId;
  }

  /** Every spell id. */
  Set<String> spellIds();

  /** Enabled spells that require discovery before binding a focus. */
  Set<String> discoverableSpellIds();

  /** Spellbooks that permanently teach a discoverable spell, or empty for an invalid id. */
  Optional<ItemStack> book(String spellId, int amount);

  /** The Spellcaster tier (1..5) a focus of {@code spellId} needs, or empty for an unknown id. */
  OptionalInt tier(String spellId);

  /** {@code amount} scrolls of {@code spellId} (1 up to a stack), or empty for an unknown id. */
  Optional<ItemStack> scroll(String spellId, int amount);

  /** The spell id a focus or scroll carries, or empty for any other item. */
  Optional<String> spellOf(ItemStack item);
}
