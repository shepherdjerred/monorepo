package com.shepherdjerred.thestorm.landmarks.adapter.paper;

import com.shepherdjerred.thestorm.landmarks.domain.LandmarksCopy;
import java.util.List;
import java.util.Objects;
import java.util.random.RandomGenerator;
import java.util.stream.Stream;
import net.kyori.adventure.text.Component;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.inventory.InventoryCloseEvent;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.InventoryHolder;
import org.bukkit.inventory.ItemStack;
import org.jspecify.annotations.Nullable;

/**
 * What one player finds in a chest. Nobody else sees it, and whatever they leave in it goes to them
 * when they close it.
 */
final class Chests implements Listener {
  private static final int SIZE = 27;

  private final RandomGenerator random;

  Chests(RandomGenerator random) {
    this.random = random;
  }

  private static final class Found implements InventoryHolder {
    private @Nullable Inventory inventory;

    @Override
    public Inventory getInventory() {
      if (inventory == null) throw new IllegalStateException("no inventory yet");
      return inventory;
    }
  }

  void open(Player player, List<ItemStack> items) {
    var holder = new Found();
    var chest =
        player
            .getServer()
            .createInventory(holder, SIZE, Component.text(LandmarksCopy.chestTitle()));
    holder.inventory = chest;
    for (var item : items) {
      var slot = random.nextInt(SIZE);
      while (chest.getItem(slot) != null) slot = (slot + 1) % SIZE;
      chest.setItem(slot, item);
    }
    player.openInventory(chest);
  }

  @EventHandler
  void onClose(InventoryCloseEvent event) {
    if (!(event.getInventory().getHolder() instanceof Found)
        || !(event.getPlayer() instanceof Player player)) return;
    var left = event.getInventory().getContents();
    event.getInventory().clear();
    Stream.of(left).filter(Objects::nonNull).forEach(item -> give(player, item));
  }

  /** Into the player's hands, or at their feet where only they can pick it up. */
  static void give(Player player, ItemStack item) {
    for (var over : player.getInventory().addItem(item).values()) {
      player
          .getWorld()
          .dropItem(
              player.getEyeLocation(),
              over,
              drop -> {
                drop.setOwner(player.getUniqueId());
                drop.setUnlimitedLifetime(true);
              });
    }
  }
}
