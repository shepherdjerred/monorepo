package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.towns.domain.lock.LockModes;
import java.util.List;
import java.util.Optional;
import java.util.OptionalInt;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.Material;
import org.bukkit.Server;
import org.bukkit.entity.Player;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.InventoryHolder;
import org.bukkit.inventory.ItemStack;

/**
 * The {@code /lock settings} chest: one switch per setting, an info item with the friend count, and
 * nothing a click can take out.
 */
final class LockSettingsMenu implements InventoryHolder {

  static final int SIZE = 27;
  static final int INFO = 4;

  /** What the menu shows. */
  record View(LockModes modes, OptionalInt friends) {}

  private record Entry(int slot, LockModes.Mode mode, Material icon, String title, String detail) {}

  private static final List<Entry> ENTRIES =
      List.of(
          new Entry(
              10,
              LockModes.Mode.AUTO_LOCK,
              Material.TRIPWIRE_HOOK,
              "Auto-lock",
              "Master switch: lock what you place"),
          new Entry(
              11,
              LockModes.Mode.CONTAINERS,
              Material.CHEST,
              "Containers",
              "Chests, barrels, furnaces, shulker boxes and hoppers"),
          new Entry(
              12,
              LockModes.Mode.DOORS,
              Material.OAK_DOOR,
              "Doors and gates",
              "Doors, trapdoors and fence gates"),
          new Entry(
              13,
              LockModes.Mode.ENTITIES,
              Material.ITEM_FRAME,
              "Frames and stands",
              "Item frames and armor stands"),
          new Entry(
              14,
              LockModes.Mode.DEFAULT_TOWN,
              Material.RED_BED,
              "Town access",
              "New locks open for your town or camp mates"),
          new Entry(
              15,
              LockModes.Mode.DEFAULT_FRIENDS,
              Material.PLAYER_HEAD,
              "Friend access",
              "New locks open for your friends"),
          new Entry(
              20,
              LockModes.Mode.PERSIST,
              Material.BOOK,
              "Persist",
              "New locks copy the lock you look at when you turn this on"),
          new Entry(
              22,
              LockModes.Mode.QUIET,
              Material.NOTE_BLOCK,
              "Quiet",
              "Successful lock commands stay quiet"),
          new Entry(
              24,
              LockModes.Mode.DROP_TRANSFER,
              Material.HOPPER,
              "Drop transfer",
              "Drop an item to put it in the container you look at"));

  private final Inventory inventory;

  private LockSettingsMenu(Server server) {
    this.inventory =
        server.createInventory(
            this, SIZE, Component.text("Lock settings", NamedTextColor.DARK_BLUE));
  }

  /** Opens the menu for {@code player}. */
  static void open(Player player, View view) {
    var menu = new LockSettingsMenu(player.getServer());
    menu.render(view);
    player.openInventory(menu.inventory);
  }

  /** The setting a click on {@code slot} changes, or empty for any other slot. */
  static Optional<LockModes.Mode> modeAt(int slot) {
    return ENTRIES.stream().filter(entry -> entry.slot() == slot).map(Entry::mode).findFirst();
  }

  /** Draws {@code view} over what is shown. */
  void render(View view) {
    inventory.setItem(INFO, info(view.friends()));
    for (var entry : ENTRIES) {
      var on = view.modes().on(entry.mode());
      inventory.setItem(
          entry.slot(),
          item(
              entry.icon(),
              Component.text(entry.title() + ": " + (on ? "On" : "Off"))
                  .color(on ? NamedTextColor.GREEN : NamedTextColor.RED),
              List.of(entry.detail(), "Click to turn " + (on ? "off" : "on"))));
    }
  }

  private static ItemStack info(OptionalInt friends) {
    var count =
        friends.isPresent()
            ? "You have " + friends.getAsInt() + (friends.getAsInt() == 1 ? " friend" : " friends")
            : "Friends are not available right now";
    return item(
        Material.PAPER,
        Component.text("Friends", NamedTextColor.GOLD),
        List.of(count, "Friends can open locks shared with them", "Manage them with /friend"));
  }

  private static ItemStack item(Material material, Component title, List<String> lore) {
    var stack = ItemStack.of(material);
    stack.editMeta(meta -> {
      meta.displayName(title.decoration(TextDecoration.ITALIC, false));
      meta.lore(
          lore.stream()
              .map(line ->
                  (Component)
                      Component.text(line, NamedTextColor.GRAY)
                          .decoration(TextDecoration.ITALIC, false))
              .toList());
    });
    return stack;
  }

  @Override
  public Inventory getInventory() {
    return inventory;
  }
}
