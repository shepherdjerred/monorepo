package com.shepherdjerred.thestorm.settings.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.ui.Screen;
import com.shepherdjerred.thestorm.core.ui.Screen.Action;
import com.shepherdjerred.thestorm.core.ui.StormScreens;
import com.shepherdjerred.thestorm.core.ui.menu.Menus;
import com.shepherdjerred.thestorm.settings.adapter.art.StormMenuPack;
import com.shepherdjerred.thestorm.settings.domain.SettingsCopy;
import java.util.function.BiConsumer;
import net.kyori.adventure.resource.ResourcePackRequest;
import net.kyori.adventure.text.Component;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.HandlerList;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.player.PlayerResourcePackStatusEvent;

/** Chooses a renderer for each new page. Pack changes never replay or reopen a player's action. */
public final class StormMenu implements StormScreens, Listener, AutoCloseable {
  private final ModuleContext context;
  private final NamespacedKey styleKey;
  private final ResourcePackRequest request;
  private final PackAccess access;
  private final IllustratedMenus illustrated;
  private final ScreenSessions sessions;

  public StormMenu(ModuleContext context) {
    this.context = context;
    this.styleKey = new NamespacedKey(context.plugin(), "menu_style");
    this.sessions = new ScreenSessions(context.time());
    var pack = StormMenuPack.load();
    this.access = new PackAccess(pack.id());
    this.request =
        ResourcePackRequest.resourcePackRequest()
            .packs(pack.requestInfo())
            .required(false)
            .replace(false)
            .prompt(Component.text(SettingsCopy.stormPack()))
            .build();
    this.illustrated = new IllustratedMenus(context, pack);
    MenuStyle.bind(context, styleKey, this::save);
    var plugins = context.plugin().getServer().getPluginManager();
    plugins.registerEvents(this, context.plugin());
    plugins.registerEvents(illustrated, context.plugin());
    context.services().provide(StormScreens.class, this);
  }

  static boolean bedrock(Player player) {
    return PackAccess.bedrock(player.getUniqueId(), player.getClientBrandName());
  }

  boolean available(String command) {
    var commands =
        context.services().require(com.shepherdjerred.thestorm.core.commands.CatalogCommands.class);
    return commands.catalog().find(command).flatMap(commands::registered).isPresent();
  }

  boolean save(Player player, MenuStyle style) {
    style.save(player, styleKey);
    if (style == MenuStyle.ILLUSTRATED
        && !bedrock(player)
        && access.request(player.getUniqueId(), true)) {
      sessions.forget(player.getUniqueId());
      illustrated.dismiss(player);
      player.sendResourcePacks(request);
      return true;
    }
    return false;
  }

  @EventHandler
  public void onStatus(PlayerResourcePackStatusEvent event) {
    var player = event.getPlayer();
    var viewer = player.getUniqueId();
    if (!access.update(viewer, event.getID(), event.getStatus())) {
      return;
    }
    if (!access.ready(viewer)) {
      illustrated.dismiss(player);
      illustrated.forget(viewer);
      if (MenuStyle.read(player, styleKey) == MenuStyle.ILLUSTRATED) {
        MenuStyle.PLAIN.save(player, styleKey);
        player.sendMessage(Component.text(SettingsCopy.stormFallback()));
      }
    } else if (MenuStyle.read(player, styleKey) == MenuStyle.ILLUSTRATED) {
      player.sendMessage(Component.text(SettingsCopy.stormReady()));
    }
  }

  @Override
  public void open(Player player, Screen screen) {
    show(player, screen, 0);
  }

  private void show(Player player, Screen screen, int index) {
    if (!player.isOnline()) {
      return;
    }
    illustrated.dismiss(player);
    var ticket = sessions.begin(player.getUniqueId());
    var page = ScreenPage.at(screen, index, (viewer, next) -> show(viewer, screen, next));
    var style = MenuStyle.read(player, styleKey);
    BiConsumer<Player, Action> choose =
        (viewer, action) -> {
          if (viewer.isOnline() && sessions.consume(viewer.getUniqueId(), ticket)) {
            if (style == MenuStyle.INVENTORY) {
              viewer.closeInventory();
            }
            illustrated.dismiss(viewer);
            action.onSelect().accept(viewer);
          }
        };
    if (style == MenuStyle.INVENTORY) {
      StandardMenus.inventory(player, page, context.services().require(Menus.class), choose);
      return;
    }
    if (style == MenuStyle.ILLUSTRATED
        && !bedrock(player)
        && access.ready(player.getUniqueId())
        && illustrated.open(player, page, action -> choose.accept(player, action))) {
      return;
    }
    if (style == MenuStyle.ILLUSTRATED && !bedrock(player) && access.offer(player.getUniqueId())) {
      page = page.withPackOffer(viewer -> save(viewer, MenuStyle.ILLUSTRATED));
    }
    StandardMenus.dialog(player, page, context.scheduler(), choose);
  }

  @EventHandler
  public void onQuit(PlayerQuitEvent event) {
    var id = event.getPlayer().getUniqueId();
    access.forget(id);
    sessions.forget(id);
    illustrated.forget(id);
  }

  @Override
  public void close() {
    sessions.clear();
    HandlerList.unregisterAll(this);
    HandlerList.unregisterAll(illustrated);
    illustrated.close();
  }
}
