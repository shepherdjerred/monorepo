package com.shepherdjerred.thestorm.messages.adapter.paper;

import com.mojang.brigadier.Command;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.core.status.GameDiscovery;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.messages.domain.MessagesCopy;
import io.papermc.paper.command.brigadier.Commands;
import java.util.List;
import java.util.UUID;
import java.util.function.BiPredicate;
import net.kyori.adventure.text.Component;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryDragEvent;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.InventoryHolder;
import org.bukkit.inventory.ItemStack;
import org.bukkit.plugin.Plugin;
import org.jspecify.annotations.Nullable;

/** A player-owned inventory for finding enabled games. */
public final class GamesMenu implements Listener {
  private static final int PAGE_SIZE = 45;
  private final Plugin plugin;
  private final GameDiscovery discovery;
  private final Scheduler scheduler;
  private final BiPredicate<Player, Inventory> openInventory;

  private static final class View implements InventoryHolder {
    private final UUID owner;
    private final List<GameDiscovery.Game> games;
    private final int page;
    private @Nullable Inventory inventory;

    View(UUID owner, List<GameDiscovery.Game> games, int page) {
      this.owner = owner;
      this.games = games;
      this.page = page;
    }

    @Override
    public Inventory getInventory() {
      if (inventory == null) throw new IllegalStateException("Menu is not built");
      return inventory;
    }
  }

  public GamesMenu(Plugin plugin, GameDiscovery discovery, Scheduler scheduler) {
    this(
        plugin,
        discovery,
        scheduler,
        (player, inventory) -> player.openInventory(inventory) != null);
  }

  GamesMenu(
      Plugin plugin,
      GameDiscovery discovery,
      Scheduler scheduler,
      BiPredicate<Player, Inventory> openInventory) {
    this.plugin = plugin;
    this.discovery = discovery;
    this.scheduler = scheduler;
    this.openInventory = openInventory;
  }

  public void register(CommandRegistrar registrar) {
    registrar.register(
        Commands.literal("games")
            .requires(source -> source.getSender() instanceof Player)
            .executes(context -> {
              if (context.getSource().getSender() instanceof Player player) open(player, 0);
              return Command.SINGLE_SUCCESS;
            })
            .build());
  }

  void open(Player player, int requestedPage) {
    var games = discovery.games();
    int page = Math.min(requestedPage, Math.max(0, (games.size() - 1) / PAGE_SIZE));
    var view = new View(player.getUniqueId(), games, page);
    var inventory =
        plugin.getServer().createInventory(view, 54, Component.text(MessagesCopy.gamesMenuTitle()));
    view.inventory = inventory;
    int start = page * PAGE_SIZE;
    for (int index = start; index < Math.min(start + PAGE_SIZE, games.size()); index++) {
      var game = games.get(index);
      var icon = ItemStack.of(Material.IRON_SWORD);
      icon.editMeta(meta -> {
        meta.displayName(Component.text(game.name()));
        meta.lore(
            List.of(
                Component.text(game.status()),
                Component.text(MessagesCopy.gamesMenuClickToJoin())));
      });
      inventory.setItem(index - start, icon);
    }
    if (games.isEmpty()) {
      var empty = ItemStack.of(Material.BARRIER);
      empty.editMeta(meta -> meta.displayName(Component.text(MessagesCopy.gamesMenuEmpty())));
      inventory.setItem(22, empty);
    }
    if (page > 0) inventory.setItem(45, button(MessagesCopy.gamesMenuPreviousPage()));
    if (start + PAGE_SIZE < games.size())
      inventory.setItem(53, button(MessagesCopy.gamesMenuNextPage()));
    if (!openInventory.test(player, inventory)) {
      player.sendMessage(
          HouseStyle.error(
              MessagesCopy.labelGames(), Component.text(MessagesCopy.gamesMenuUnavailable())));
    }
  }

  private static ItemStack button(String label) {
    var item = ItemStack.of(Material.ARROW);
    item.editMeta(meta -> meta.displayName(Component.text(label)));
    return item;
  }

  @EventHandler
  void click(InventoryClickEvent event) {
    if (!(event.getView().getTopInventory().getHolder() instanceof View view)) return;
    event.setCancelled(true);
    if (!(event.getWhoClicked() instanceof Player player)
        || !view.owner.equals(player.getUniqueId())) return;
    int slot = event.getRawSlot();
    if (slot == 45 && view.page > 0) {
      later(() -> reopen(player, view, view.page - 1));
    } else if (slot == 53 && (view.page + 1) * PAGE_SIZE < view.games.size()) {
      later(() -> reopen(player, view, view.page + 1));
    } else if (slot >= 0 && slot < PAGE_SIZE) {
      int index = view.page * PAGE_SIZE + slot;
      if (index >= view.games.size()) return;
      var selected = view.games.get(index);
      later(() -> join(player, view, selected));
    }
  }

  @EventHandler
  void drag(InventoryDragEvent event) {
    if (event.getView().getTopInventory().getHolder() instanceof View) event.setCancelled(true);
  }

  private void later(Runnable task) {
    scheduler.runOnMainThread(task);
  }

  private void reopen(Player player, View view, int page) {
    if (isViewing(player, view)) {
      open(player, page);
    }
  }

  private void join(Player player, View view, GameDiscovery.Game selected) {
    if (!isViewing(player, view)) return;
    boolean available =
        discovery.games().stream()
            .anyMatch(game ->
                game.id().equals(selected.id()) && game.command().equals(selected.command()));
    if (!available) {
      open(player, 0);
      return;
    }
    player.closeInventory();
    player.performCommand(selected.command());
  }

  private static boolean isViewing(Player player, View view) {
    return player.isOnline() && player.getOpenInventory().getTopInventory().getHolder() == view;
  }
}
