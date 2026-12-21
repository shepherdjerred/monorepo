package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.domain.geometry.BlockPos;
import java.util.List;
import java.util.UUID;
import org.bukkit.Material;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.InventoryHolder;
import org.jspecify.annotations.Nullable;

/** Holds the state and actions of one server-owned survival station menu. */
final class SurvivalMenuModels {
  private SurvivalMenuModels() {}

  record Choice(String label, Material icon, Runnable buy, String description) {
    Choice(String label, Material icon, Runnable buy) {
      this(label, icon, buy, "");
    }
  }

  enum Page {
    CRAFT,
    BANK,
    LOCKER,
    NODE,
    BOON,
    AUGMENT,
    SWAP
  }

  static final class Menu implements InventoryHolder {
    final UUID owner;
    final BlockPos station;
    final List<Choice> choices;
    final Page page;
    @Nullable Inventory inventory;

    Menu(UUID owner, BlockPos station, List<Choice> choices, Page page) {
      this.owner = owner;
      this.station = station;
      this.choices = List.copyOf(choices);
      this.page = page;
    }

    @Override
    public Inventory getInventory() {
      if (inventory == null) {
        throw new IllegalStateException("Menu is not built");
      }
      return inventory;
    }
  }
}
