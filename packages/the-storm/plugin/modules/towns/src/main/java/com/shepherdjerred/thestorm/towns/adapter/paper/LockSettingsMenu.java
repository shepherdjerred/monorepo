package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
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
              TownsCopy.lockSettingsAutoLockTitle(),
              TownsCopy.lockSettingsAutoLockDetail()),
          new Entry(
              11,
              LockModes.Mode.CONTAINERS,
              Material.CHEST,
              TownsCopy.lockSettingsContainersTitle(),
              TownsCopy.lockSettingsContainersDetail()),
          new Entry(
              12,
              LockModes.Mode.DOORS,
              Material.OAK_DOOR,
              TownsCopy.lockSettingsDoorsTitle(),
              TownsCopy.lockSettingsDoorsDetail()),
          new Entry(
              13,
              LockModes.Mode.ENTITIES,
              Material.ITEM_FRAME,
              TownsCopy.lockSettingsEntitiesTitle(),
              TownsCopy.lockSettingsEntitiesDetail()),
          new Entry(
              14,
              LockModes.Mode.DEFAULT_TOWN,
              Material.RED_BED,
              TownsCopy.lockSettingsTownAccessTitle(),
              TownsCopy.lockSettingsTownAccessDetail()),
          new Entry(
              15,
              LockModes.Mode.DEFAULT_FRIENDS,
              Material.PLAYER_HEAD,
              TownsCopy.lockSettingsFriendAccessTitle(),
              TownsCopy.lockSettingsFriendAccessDetail()),
          new Entry(
              20,
              LockModes.Mode.PERSIST,
              Material.BOOK,
              TownsCopy.lockSettingsPersistTitle(),
              TownsCopy.lockSettingsPersistDetail()),
          new Entry(
              22,
              LockModes.Mode.QUIET,
              Material.NOTE_BLOCK,
              TownsCopy.lockSettingsQuietTitle(),
              TownsCopy.lockSettingsQuietDetail()),
          new Entry(
              24,
              LockModes.Mode.DROP_TRANSFER,
              Material.HOPPER,
              TownsCopy.lockSettingsDropTransferTitle(),
              TownsCopy.lockSettingsDropTransferDetail()));

  private final Inventory inventory;

  private LockSettingsMenu(Server server) {
    this.inventory =
        server.createInventory(
            this, SIZE, Component.text(TownsCopy.lockSettingsTitle(), NamedTextColor.DARK_BLUE));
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
              Component.text(
                      TownsCopy.lockSettingsEntryTitle(
                          entry.title(),
                          on ? TownsCopy.lockSettingsEntryOn() : TownsCopy.lockSettingsEntryOff()))
                  .color(on ? NamedTextColor.GREEN : NamedTextColor.RED),
              List.of(
                  entry.detail(),
                  TownsCopy.lockSettingsEntryClick(
                      on ? TownsCopy.commonStateOff() : TownsCopy.commonStateOn()))));
    }
  }

  private static ItemStack info(OptionalInt friends) {
    var count =
        friends.isPresent()
            ? (friends.getAsInt() == 1
                ? TownsCopy.lockSettingsFriendsOne(friends.getAsInt())
                : TownsCopy.lockSettingsFriendsMany(friends.getAsInt()))
            : TownsCopy.lockSettingsFriendsUnavailable();
    return item(
        Material.PAPER,
        Component.text(TownsCopy.lockSettingsFriendsTitle(), NamedTextColor.GOLD),
        List.of(
            count,
            TownsCopy.lockSettingsFriendsLoreOpen(),
            TownsCopy.lockSettingsFriendsLoreManage()));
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
