package com.shepherdjerred.thestorm.settings.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.AccessSupport.Area;
import com.shepherdjerred.thestorm.core.players.AccessSupport.Target;
import com.shepherdjerred.thestorm.core.players.KnownPlayer;
import com.shepherdjerred.thestorm.core.players.PlayerDirectory;
import com.shepherdjerred.thestorm.core.players.PlayerVisibility;
import com.shepherdjerred.thestorm.core.ui.Screen;
import com.shepherdjerred.thestorm.core.ui.Screen.Action;
import com.shepherdjerred.thestorm.core.ui.StormScreens;
import com.shepherdjerred.thestorm.core.ui.dialog.DialogText;
import com.shepherdjerred.thestorm.core.ui.dialog.Dialogs;
import com.shepherdjerred.thestorm.core.ui.dialog.TextField;
import com.shepherdjerred.thestorm.settings.domain.SettingsCopy;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.Locale;
import java.util.Optional;
import java.util.function.BiConsumer;
import java.util.function.Consumer;
import net.kyori.adventure.text.Component;
import org.bukkit.Material;
import org.bukkit.entity.Player;

/** Names are only for display. Once selected, both accounts stay bound to their ids. */
record AccessPicker(ModuleContext context, BiConsumer<Player, String> submit) {
  void choose(Player actor, Area area, Optional<KnownPlayer> owner) {
    if (!AccessCommands.can(actor, area, "inspect")) return;
    var title = owner.isPresent() ? SettingsCopy.accessOther() : SettingsCopy.accessOwner();
    var body =
        owner
            .map(known -> SettingsCopy.accessFor(actor.getName(), known.lastName()))
            .orElseGet(SettingsCopy::accessSelect);
    var actions = new ArrayList<Action>();
    actions.add(
        new Action(
            "search",
            Material.WRITABLE_BOOK,
            Component.text(SettingsCopy.accessSearch()),
            viewer -> text(viewer, title, 36, name -> lookup(viewer, area, owner, name))));
    if (owner.isPresent()) {
      var account = owner.orElseThrow().uuid();
      actions.add(
          new Action(
              "history",
              Material.CLOCK,
              Component.text(SettingsCopy.accessHistory()),
              viewer -> submit.accept(viewer, "history " + key(area) + " " + account)));
    }
    actor.getServer().getOnlinePlayers().stream()
        .filter(player -> PlayerVisibility.visibleTo(actor, player))
        .sorted(Comparator.comparing(Player::getName))
        .forEachOrdered(player -> {
          var id = player.getUniqueId().toString();
          actions.add(
              new Action(
                  id,
                  Material.PLAYER_HEAD,
                  Component.text(player.getName()),
                  viewer -> lookup(viewer, area, owner, id)));
        });
    context
        .services()
        .require(StormScreens.class)
        .open(actor, new Screen(Component.text(title), Component.text(body), actions));
  }

  private void lookup(Player actor, Area area, Optional<KnownPlayer> owner, String name) {
    if (!AccessCommands.can(actor, area, "inspect")) return;
    var _ =
        context
            .services()
            .require(PlayerDirectory.class)
            .byName(name)
            .whenCompleteAsync(
                (found, failure) -> {
                  if (!AccessCommands.can(actor, area, "inspect")) return;
                  if (failure != null || found == null || found.isEmpty()) {
                    actor.sendMessage(Component.text(SettingsCopy.accessUnavailable()));
                    return;
                  }
                  var selected = found.orElseThrow();
                  if (!AccessCommands.visible(actor, selected.uuid())) {
                    actor.sendMessage(Component.text(SettingsCopy.accessUnavailable()));
                    return;
                  }
                  if (owner.isEmpty()) choose(actor, area, found);
                  else scope(actor, area, owner.orElseThrow(), selected);
                },
                context.scheduler().mainThread());
  }

  private void scope(Player actor, Area area, KnownPlayer owner, KnownPlayer other) {
    var prefix = "inspect " + key(area) + " " + owner.uuid() + " " + other.uuid() + " ";
    if (area == Area.FRIEND) {
      submit.accept(actor, prefix + "pair");
      return;
    }
    var label = area == Area.LOCK ? SettingsCopy.accessLock() : SettingsCopy.accessChunk();
    text(
        actor,
        SettingsCopy.accessScope(owner.lastName(), other.lastName(), label),
        96,
        scope -> submit.accept(actor, prefix + scope));
  }

  Action change(Target target, String owner, String action, String label) {
    var prefix =
        action
            + " "
            + key(target.area())
            + " "
            + target.owner()
            + " "
            + target.other()
            + " "
            + target.scope()
            + " ";
    return new Action(
        action,
        Material.PAPER,
        Component.text(label),
        actor ->
            text(
                actor,
                SettingsCopy.accessFor(actor.getName(), owner)
                    + " · "
                    + SettingsCopy.accessSyntax(),
                160,
                reason -> submit.accept(actor, prefix + reason)));
  }

  private void text(Player actor, String body, int max, Consumer<String> next) {
    var dialog = new Dialogs(actor.getServer(), context.scheduler(), Duration.ofMinutes(2));
    dialog.text(
        actor,
        new DialogText(SettingsCopy.accessTitle(), body, SettingsCopy.accessNext()),
        new TextField(SettingsCopy.accessInput(), "", max),
        input -> {
          if (!actor.isOnline() || !AccessCommands.allowed(actor)) return;
          if (input.isBlank() || (max < 160 && input.chars().anyMatch(Character::isWhitespace))) {
            actor.sendMessage(Component.text(SettingsCopy.accessUnavailable()));
            return;
          }
          next.accept(input.strip());
        });
  }

  private static String key(Area area) {
    return area.name().toLowerCase(Locale.ROOT);
  }
}
