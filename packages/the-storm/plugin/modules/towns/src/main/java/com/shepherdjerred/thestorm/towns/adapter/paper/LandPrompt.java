package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.DelegatedCommand;
import com.shepherdjerred.thestorm.core.ui.Screen;
import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Consumer;
import net.kyori.adventure.text.Component;
import org.bukkit.Material;
import org.bukkit.entity.Player;

/** A modal confirms only the exact review that created it, never the viewer's next preview. */
record LandPrompt(Optional<ModuleContext> context) {
  static final LandPrompt CHAT = new LandPrompt(Optional.empty());

  static LandPrompt menu(ModuleContext context) {
    return new LandPrompt(Optional.of(context));
  }

  <T> void review(Player player, String details, Map<UUID, T> pending, Consumer<Player> accept) {
    if (context.isEmpty()) return;
    var id = player.getUniqueId();
    var shown = java.util.Objects.requireNonNull(pending.get(id));
    confirm(
        player,
        details,
        p -> {
          if (shown.equals(pending.get(id))) accept.accept(p);
          else p.sendMessage(Notices.error(TownsCopy.expansionExpired()));
        },
        p -> pending.remove(id, shown));
  }

  void confirm(Player player, String details, Consumer<Player> accept, Consumer<Player> cancel) {
    var actor = player.getUniqueId();
    show(
        player,
        TownsCopy.landReview(),
        details,
        List.of(
            action(
                "confirm",
                Material.LIME_DYE,
                TownsCopy.landConfirm(),
                p -> {
                  if (actor.equals(p.getUniqueId()) && !DelegatedCommand.active()) accept.accept(p);
                }),
            action(
                "cancel",
                Material.RED_DYE,
                TownsCopy.landCancel(),
                p -> {
                  if (actor.equals(p.getUniqueId())) {
                    cancel.accept(p);
                    p.sendMessage(Notices.info(TownsCopy.landCancelled()));
                  }
                })));
  }

  static Screen.Action action(String id, Material icon, String title, Consumer<Player> select) {
    return new Screen.Action(id, icon, Component.text(title), select);
  }

  void show(Player player, String title, String body, List<Screen.Action> actions) {
    context
        .orElseThrow()
        .services()
        .find(com.shepherdjerred.thestorm.core.ui.StormScreens.class)
        .ifPresentOrElse(
            screens ->
                screens.open(
                    player, new Screen(Component.text(title), Component.text(body), actions)),
            () -> player.sendMessage(Notices.info(TownsCopy.landUnavailable())));
  }
}
