package com.shepherdjerred.thestorm.titles.adapter.paper;

import java.util.Map;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.InventoryHolder;
import org.jspecify.annotations.Nullable;

/** InventoryHolder for the paginated Titles Chest GUI. */
public final class TitleMenuHolder implements InventoryHolder {

  private final int page;
  private final int totalPages;
  private final Map<Integer, String> titleSlots;
  private @Nullable Inventory inventory;

  public TitleMenuHolder(int page, int totalPages, Map<Integer, String> titleSlots) {
    this.page = page;
    this.totalPages = totalPages;
    this.titleSlots = Map.copyOf(titleSlots);
  }

  public int page() {
    return page;
  }

  public int totalPages() {
    return totalPages;
  }

  public Map<Integer, String> titleSlots() {
    return titleSlots;
  }

  void bind(Inventory inventory) {
    this.inventory = inventory;
  }

  @Override
  public Inventory getInventory() {
    if (inventory == null) {
      throw new IllegalStateException("inventory not bound");
    }
    return inventory;
  }
}
