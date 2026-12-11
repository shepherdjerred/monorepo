package com.shepherdjerred.thestorm.spells.adapter.paper;

import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import java.util.Map;
import java.util.Optional;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.InventoryHolder;
import org.jspecify.annotations.Nullable;

/**
 * Marks an inventory as one view of the {@code /spells} menu and remembers what it shows: the tier
 * tab, the page and which spell sits in which slot.
 */
final class SpellMenuHolder implements InventoryHolder {

  private final int tier;
  private final int page;
  private final Map<Integer, SpellKind> spellSlots;
  private @Nullable Inventory inventory;

  SpellMenuHolder(int tier, int page, Map<Integer, SpellKind> spellSlots) {
    this.tier = tier;
    this.page = page;
    this.spellSlots = Map.copyOf(spellSlots);
  }

  int tier() {
    return tier;
  }

  int page() {
    return page;
  }

  Optional<SpellKind> spellAt(int slot) {
    return Optional.ofNullable(spellSlots.get(slot));
  }

  void bind(Inventory inventory) {
    this.inventory = inventory;
  }

  @Override
  public Inventory getInventory() {
    var bound = inventory;
    if (bound == null) {
      throw new IllegalStateException("spell menu inventory not bound");
    }
    return bound;
  }
}
