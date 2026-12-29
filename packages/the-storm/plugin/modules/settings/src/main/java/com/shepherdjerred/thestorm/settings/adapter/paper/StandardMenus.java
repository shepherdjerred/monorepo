package com.shepherdjerred.thestorm.settings.adapter.paper;

import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.core.ui.Screen.Action;
import com.shepherdjerred.thestorm.core.ui.menu.MenuButton;
import com.shepherdjerred.thestorm.core.ui.menu.MenuPage;
import com.shepherdjerred.thestorm.core.ui.menu.Menus;
import io.papermc.paper.dialog.Dialog;
import io.papermc.paper.registry.data.dialog.ActionButton;
import io.papermc.paper.registry.data.dialog.DialogBase;
import io.papermc.paper.registry.data.dialog.action.DialogAction;
import io.papermc.paper.registry.data.dialog.body.DialogBody;
import io.papermc.paper.registry.data.dialog.type.DialogType;
import java.util.List;
import java.util.function.BiConsumer;
import me.chubbyduck.canvas.core.atlas.StyledText;
import net.kyori.adventure.text.event.ClickCallback;
import org.bukkit.Material;
import org.bukkit.entity.Player;

final class StandardMenus {
  private StandardMenus() {}

  /** Geyser translates a single plain body and single column of actions into a simple form. */
  static void dialog(
      Player player, ScreenPage page, Scheduler scheduler, BiConsumer<Player, Action> choose) {
    var options = ClickCallback.Options.builder().lifetime(ScreenSessions.LIFETIME).uses(1).build();
    var buttons =
        page.actions()
            .map(action ->
                ActionButton.builder(page.label(action))
                    .width(210)
                    .action(
                        DialogAction.customClick(
                            (response, audience) -> {
                              if (audience instanceof Player viewer) {
                                scheduler.runOnMainThread(() -> choose.accept(viewer, action));
                              }
                            },
                            options))
                    .build())
            .toList();
    var base =
        DialogBase.builder(page.title())
            .canCloseWithEscape(true)
            .afterAction(DialogBase.DialogAfterAction.CLOSE)
            .body(List.of(DialogBody.plainMessage(page.body())))
            .build();
    player.showDialog(
        Dialog.create(factory ->
            factory.empty().base(base).type(DialogType.multiAction(buttons).columns(1).build())));
  }

  static void inventory(
      Player player, ScreenPage page, Menus menus, BiConsumer<Player, Action> choose) {
    var builder = MenuPage.builder(page.title(), 4);
    var lore = StyledText.wrap(page.body(), 210);
    builder.set(4, MenuButton.label(MenuButton.icon(Material.BOOK, page.title(), lore)));
    var slot = 10;
    for (var action : page.items()) {
      builder.set(
          slot++,
          MenuButton.of(
              MenuButton.icon(action.icon(), page.label(action), lore),
              (viewer, click) -> choose.accept(viewer, action)));
    }
    slot = 28;
    for (var action : page.navigation()) {
      builder.set(
          slot,
          MenuButton.of(
              MenuButton.icon(action.icon(), action.label(), List.of()),
              (viewer, click) -> choose.accept(viewer, action)));
      slot += 2;
    }
    menus.open(player, builder.build());
  }
}
